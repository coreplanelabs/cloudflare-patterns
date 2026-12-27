export interface Doc {
	slug: string;
	title: string;
	tags: string[];
	url: string;
	body: string;
}

export const DOCS: Doc[] = [
	{
		slug: "reset-password",
		title: "Reset your password",
		tags: ["account", "security"],
		url: "https://example.com/help/reset-password",
		body: "Open the sign-in page and choose Forgot password. We email a link that works for 30 minutes and only once. If the email does not arrive, check that the address matches your account and look in your spam folder. An administrator can also send a reset link from the Members page.",
	},
	{
		slug: "invite-teammates",
		title: "Invite teammates to a workspace",
		tags: ["workspace", "members"],
		url: "https://example.com/help/invite-teammates",
		body: "Go to Settings, then Members, and choose Invite. Enter one email address per line. Each invite expires after 7 days. Members can invite other members; only owners can make someone an owner. A workspace on the free plan holds up to 5 members.",
	},
	{
		slug: "export-data",
		title: "Export your data as CSV or JSON",
		tags: ["data", "export"],
		url: "https://example.com/help/export-data",
		body: "Go to Settings, then Data, and choose Export. Pick CSV for spreadsheets or JSON to import into another tool. Exports over 50 MB are split into several files. We email a download link when the export is ready, and the link works for 24 hours.",
	},
	{
		slug: "billing-invoices",
		title: "Find invoices and change your billing details",
		tags: ["billing", "invoices"],
		url: "https://example.com/help/billing-invoices",
		body: "Owners see every invoice under Settings, then Billing. Change the card, the billing email or the VAT number on the same page; the change applies to the next invoice. A failed payment is retried three times over 7 days before the workspace moves to the free plan.",
	},
	{
		slug: "api-keys",
		title: "Create and rotate API keys",
		tags: ["api", "security"],
		url: "https://example.com/help/api-keys",
		body: "Go to Settings, then API keys, and choose Create key. We show the key once, so store it in your secret manager. To rotate, create a new key, deploy it, then delete the old one. A deleted key stops working within a minute.",
	},
	{
		slug: "delete-account",
		title: "Delete your account",
		tags: ["account", "data"],
		url: "https://example.com/help/delete-account",
		body: "Go to Settings, then Account, and choose Delete account. If you own a workspace, transfer it or delete it first. We remove your data within 30 days. Export anything you want to keep before you delete, because we cannot restore a deleted account.",
	},
];
