CREATE TABLE `scenes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`public_id` char(26) NOT NULL,
	`share_token` char(48) NOT NULL,
	`title` varchar(255) NOT NULL DEFAULT '',
	`user_id` bigint unsigned,
	`customer_session_hash` char(64),
	`order_id` bigint unsigned,
	`room_json` json NOT NULL,
	`items_json` json NOT NULL,
	`camera_json` json,
	`render_settings_json` json,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `scenes_id` PRIMARY KEY(`id`),
	CONSTRAINT `scenes_public_id_uq` UNIQUE(`public_id`),
	CONSTRAINT `scenes_share_token_uq` UNIQUE(`share_token`)
);
--> statement-breakpoint
ALTER TABLE `orders` ADD `scene_json` json;--> statement-breakpoint
ALTER TABLE `scenes` ADD CONSTRAINT `scenes_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scenes` ADD CONSTRAINT `scenes_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `scenes_user_idx` ON `scenes` (`user_id`);--> statement-breakpoint
CREATE INDEX `scenes_session_idx` ON `scenes` (`customer_session_hash`);--> statement-breakpoint
CREATE INDEX `scenes_order_idx` ON `scenes` (`order_id`);