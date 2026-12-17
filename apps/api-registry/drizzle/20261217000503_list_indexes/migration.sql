CREATE INDEX "verified_accounts_code_network_id_created_at_id_idx" ON "verified_accounts_code" ("network_id","created_at","id");--> statement-breakpoint
CREATE INDEX "verified_account_components_package_id_idx" ON "verified_account_components" ("package_id");--> statement-breakpoint
CREATE INDEX "verified_notes_script_network_id_created_at_id_idx" ON "verified_notes_script" ("network_id","created_at","id");--> statement-breakpoint
CREATE INDEX "verified_notes_script_package_id_idx" ON "verified_notes_script" ("package_id");