import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pool } from '../db.js'
import { decryptPersonalData, encryptPersonalData, fingerprintPhoneSearchTokens, isPersonalDataEncryptionConfigured } from '../services/personal-data.js'

try {
  // Garantir a tabela de controle de migrações
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)

  const appliedRows = await pool.query<{ name: string; checksum: string }>(
    'SELECT name, checksum FROM schema_migrations',
  )
  const appliedMap = new Map(appliedRows.rows.map((row) => [row.name, row.checksum]))

  const migrations = [
    '001_init.sql',
    '002_session_store_sid.sql',
    '003_collaborators.sql',
    '004_encrypt_collaborator_birth_dates.sql',
    '005_leave_and_child_gender.sql',
    '006_tickets_and_schedule.sql',
    '007_ticket_sync_activation.sql',
    '008_init_ticket_sync_state.sql',
    '009_ticket_activity_and_files.sql',
    '010_collaborator_photos_programming_supplies.sql',
    '011_enterprise_information.sql',
    '012_collaborator_deletion_audit.sql',
    '013_optional_employee_data_and_registration.sql',
    '014_custom_collaborator_roles.sql',
    '015_standalone_programming.sql',
    '016_programming_role_visibility.sql',
    '017_programming_completion_and_foremen.sql',
    '018_user_profiles.sql',
    '019_signature_pin_protection.sql',
    '020_persist_user_profile_name.sql',
    '021_subsubject_warranties.sql',
    '022_legal_processes.sql',
    '023_legal_process_collaboration.sql',
    '024_ticket_tags_and_cv_conversation.sql',
    '025_user_page_access.sql',
    '026_decimal_ticket_workflow_order.sql',
    '027_legal_process_csv_imports.sql',
    '028_personal_activities.sql',
    '029_personal_activity_default_columns.sql',
    '030_seed_personal_activity_boards.sql',
    '031_personal_activity_details.sql',
    '032_legal_process_enterprises.sql',
    '033_legal_process_items.sql',
    '034_cvcrm_subject_catalog.sql',
    '035_personal_activity_tags.sql',
    '036_collaborator_uniforms_and_leave_history.sql',
    '037_legal_process_programming.sql',
    '038_inventory_management.sql',
    '039_inventory_locations_and_profile_signatures.sql',
    '040_enterprise_work_address.sql',
    '041_legal_process_conclusions.sql',
    '042_legal_process_conclusion_history.sql',
    '043_legal_process_tags.sql',
    '044_process_number_inventory_access_and_phone_index.sql',
    '045_allow_multiple_admins_and_collaborator_absences.sql',
    '046_security_audit_notifications_and_permissions.sql',
    '047_personal_activities_priority_checklist_and_schema_migrations.sql',
    '048_session_timeout_and_live_sync_settings.sql',
    '049_programming_completion_flag_and_term_delivery.sql',
    '050_dashboard_performance_indexes.sql',
    '051_calendar_and_working_hours.sql',
    '052_stock_units_and_inspections.sql',
    '053_stock_unit_notifications_and_delivery.sql',
    '054_enterprise_work_status.sql',
    '055_whatsapp_settings.sql',
    '056_clean_api_validation_access.sql',
    '057_collaborator_absence_times.sql',
    '058_sienge_daily_request_usage.sql',
    '059_sienge_stock_snapshots_and_movements.sql',
    '060_sienge_allow_negative_stock_balances.sql',
    '061_sienge_snapshot_item_identifiers.sql',
    '062_sienge_stock_movement_batches_and_uniforms.sql',
    '063_unified_tasks_personal_activities.sql',
    '064_enterprise_documents_repository.sql',
    '065_programming_cancellation.sql',
    '066_cvcrm_programming_comment_sync.sql',
    '067_ticket_visits.sql',
    '068_ticket_visits_unique_draft.sql',
    '069_collaborator_cost_center_and_multi_ticket_programming.sql',
    '070_legal_processes_archive.sql',
    '071_user_access_profiles.sql',
    '072_maintenances.sql',
    '073_maintenances_kind.sql',
    '074_completion_term_drafts.sql',
    '075_user_email_notification_preferences.sql',
    '076_ticket_execution_photos.sql',
    '077_user_term_permissions.sql',
  ]

  let newlyAppliedCount = 0

  for (const migrationName of migrations) {
    const migration = await readFile(resolve('server/migrations', migrationName), 'utf8')
    const hash = createHash('sha256').update(migration).digest('hex')

    // Se já foi aplicada com o mesmo hash, pula
    if (appliedMap.has(migrationName)) {
      continue
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(migration)
      await client.query(
        `INSERT INTO schema_migrations (name, checksum, applied_at)
         VALUES ($1, $2, now())
         ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
        [migrationName, hash],
      )
      await client.query('COMMIT')
      newlyAppliedCount++
      console.log(`[migração] Aplicada: ${migrationName}`)
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  }

  // Backfills idempotentes legados
  const legacyDateColumn = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'collaborators'
         AND column_name = 'birth_date'
     ) AS exists`,
  )

  if (legacyDateColumn.rows[0].exists) {
    const existing = await pool.query<{ id: string; birth_date: string }>(
      `SELECT id, birth_date::text FROM collaborators WHERE birth_date_ciphertext IS NULL`,
    )
    if (existing.rowCount && !isPersonalDataEncryptionConfigured()) {
      throw new Error('Configure PII_ENCRYPTION_KEY antes de migrar datas de nascimento existentes.')
    }

    for (const collaborator of existing.rows) {
      await pool.query(
        `UPDATE collaborators SET birth_date_ciphertext = $1 WHERE id = $2`,
        [encryptPersonalData(collaborator.birth_date, 'birth-date'), collaborator.id],
      )
    }
    await pool.query('ALTER TABLE collaborators DROP COLUMN birth_date')
  }

  await pool.query('ALTER TABLE collaborators ALTER COLUMN birth_date_ciphertext SET NOT NULL')

  const childrenWithoutGender = await pool.query<{ id: string }>(
    `SELECT id FROM collaborator_children WHERE gender_ciphertext IS NULL`,
  )
  if (childrenWithoutGender.rowCount && !isPersonalDataEncryptionConfigured()) {
    throw new Error('Configure PII_ENCRYPTION_KEY antes de migrar gênero de filhos existentes.')
  }
  for (const child of childrenWithoutGender.rows) {
    await pool.query(
      `UPDATE collaborator_children SET gender_ciphertext = $1 WHERE id = $2`,
      [encryptPersonalData('nao_informar', 'child-gender'), child.id],
    )
  }
  await pool.query('ALTER TABLE collaborator_children ALTER COLUMN gender_ciphertext SET NOT NULL')

  if (isPersonalDataEncryptionConfigured()) {
    const ticketsWithoutPhoneTokens = await pool.query<{ source_id: string; customer_phone_ciphertext: string }>(
      `SELECT source_id::text, customer_phone_ciphertext
       FROM tickets
       WHERE customer_phone_ciphertext IS NOT NULL AND customer_phone_tokens IS NULL`,
    )
    for (const ticket of ticketsWithoutPhoneTokens.rows) {
      const phone = decryptPersonalData(ticket.customer_phone_ciphertext, 'ticket-phone')
      await pool.query(
        `UPDATE tickets SET customer_phone_tokens = $1 WHERE source_id = $2`,
        [fingerprintPhoneSearchTokens(phone), ticket.source_id],
      )
    }
  }

  console.log(`Migrações PostgreSQL concluídas com sucesso (${newlyAppliedCount} nova(s) aplicada(s)).`)
} catch (error) {
  console.error('Não foi possível aplicar a migração:', error)
  process.exitCode = 1
} finally {
  await pool.end()
}
