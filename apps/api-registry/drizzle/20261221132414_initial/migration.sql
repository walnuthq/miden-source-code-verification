CREATE TABLE `packages` (
	`id` text PRIMARY KEY,
	`name` text DEFAULT '' NOT NULL,
	`type` text DEFAULT 'account-component' NOT NULL,
	`files` text DEFAULT '{}' NOT NULL,
	`commitment` text DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000' NOT NULL,
	`manifest` text DEFAULT '{}' NOT NULL,
	`entrypoint` text,
	`built_with` text,
	`read_only` text NOT NULL,
	`parameters` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "packages_type_check" CHECK("type" in ('library', 'executable', 'kernel', 'account-component', 'note', 'transaction-script'))
);
--> statement-breakpoint
CREATE TABLE `verified_accounts_code` (
	`id` text PRIMARY KEY,
	`network_id` text NOT NULL,
	`code` text DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `verified_account_components` (
	`id` text PRIMARY KEY,
	`verified_account_id` text NOT NULL,
	`package_id` text NOT NULL,
	`packageCommitment` text DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000' NOT NULL,
	`source` text DEFAULT 'unknown' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_verified_account_components_verified_account_id_verified_accounts_code_id_fk` FOREIGN KEY (`verified_account_id`) REFERENCES `verified_accounts_code`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_verified_account_components_package_id_packages_id_fk` FOREIGN KEY (`package_id`) REFERENCES `packages`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `verified_notes_script` (
	`id` text PRIMARY KEY,
	`network_id` text NOT NULL,
	`script` text DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000' NOT NULL,
	`source` text DEFAULT 'unknown' NOT NULL,
	`package_id` text NOT NULL,
	`packageCommitment` text DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_verified_notes_script_package_id_packages_id_fk` FOREIGN KEY (`package_id`) REFERENCES `packages`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `packages_commitment_idx` ON `packages` (`commitment`);--> statement-breakpoint
CREATE UNIQUE INDEX `verified_accounts_code_network_id_code_idx` ON `verified_accounts_code` (`network_id`,`code`);--> statement-breakpoint
CREATE INDEX `verified_accounts_code_network_id_created_at_id_idx` ON `verified_accounts_code` (`network_id`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `verified_account_components_account_commitment_idx` ON `verified_account_components` (`verified_account_id`,`packageCommitment`);--> statement-breakpoint
CREATE INDEX `verified_account_components_package_id_idx` ON `verified_account_components` (`package_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `verified_notes_script_network_id_script_idx` ON `verified_notes_script` (`network_id`,`script`);--> statement-breakpoint
CREATE INDEX `verified_notes_script_network_id_created_at_id_idx` ON `verified_notes_script` (`network_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `verified_notes_script_package_id_idx` ON `verified_notes_script` (`package_id`);