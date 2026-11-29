import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";

// Posta's local mail cache. The schema belongs to the Posta app: read only, never write.
export const DB_PATH = join(homedir(), "Library", "Application Support", "Posta", "posta.sqlite");

export function databaseExists(): boolean {
  try {
    return existsSync(DB_PATH);
  } catch {
    return false;
  }
}

export type AccountRow = {
  id: string;
  email: string;
  displayName: string | null;
  customName: string | null;
  colorName: string;
};

export type MessageRow = {
  id: string;
  accountId: string;
  subject: string;
  senderName: string | null;
  senderEmail: string;
  snippet: string;
  sortDate: string;
  isUnread: number;
  isStarred: number;
  hasAttachments: number;
};

export type MessageFilter = {
  accountId?: string;
  search?: string;
  unreadInboxOnly?: boolean;
  includeHiddenAccounts?: boolean;
  limit?: number;
};

export const ACCOUNTS_QUERY = `
SELECT id, email, display_name AS displayName, custom_name AS customName, color_name AS colorName
FROM accounts
ORDER BY sort_order, email`;

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function likePattern(term: string): string {
  const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`);
  return sqlString(`%${escaped}%`);
}

function hasLabel(gmailLabelId: string): string {
  return `EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
    WHERE ml.message_id = m.id AND l.gmail_label_id = ${sqlString(gmailLabelId)})`;
}

// Posta hides trash, spam and drafts from its lists.
const NOT_HIDDEN = `NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
  WHERE ml.message_id = m.id AND l.gmail_label_id IN ('TRASH', 'SPAM', 'DRAFT'))`;

function whereClause({ accountId, search, unreadInboxOnly, includeHiddenAccounts }: MessageFilter): string {
  const conditions = [NOT_HIDDEN];
  if (accountId) {
    conditions.push(`m.account_id = ${sqlString(accountId)}`);
  } else if (unreadInboxOnly && !includeHiddenAccounts) {
    // Match Posta's All Inboxes and Dock badge, which leave out accounts excluded from the unified inbox.
    // Posta counts messages (not threads) by is_unread. Posta profiles live in its UserDefaults and are not applied here.
    conditions.push("m.account_id IN (SELECT id FROM accounts WHERE include_in_unified_inbox = 1)");
  }
  if (unreadInboxOnly) {
    conditions.push("m.is_unread = 1", hasLabel("INBOX"));
  }
  for (const term of (search ?? "").trim().split(/\s+/).filter(Boolean)) {
    const pattern = likePattern(term);
    conditions.push(
      `(m.subject LIKE ${pattern} ESCAPE '\\' OR m.sender_name LIKE ${pattern} ESCAPE '\\'` +
        ` OR m.sender_email LIKE ${pattern} ESCAPE '\\' OR m.snippet LIKE ${pattern} ESCAPE '\\')`,
    );
  }
  return conditions.join("\n  AND ");
}

export function messagesQuery(filter: MessageFilter): string {
  return `
SELECT m.id, m.account_id AS accountId, m.subject, m.sender_name AS senderName, m.sender_email AS senderEmail,
  m.snippet, COALESCE(m.internal_date, m.date) AS sortDate, m.is_unread AS isUnread, m.is_starred AS isStarred,
  m.has_attachments AS hasAttachments
FROM messages m
WHERE ${whereClause(filter)}
ORDER BY sortDate DESC
LIMIT ${Math.max(1, Math.floor(filter.limit ?? 200))}`;
}

export function messageCountQuery(filter: MessageFilter): string {
  return `SELECT COUNT(*) AS count FROM messages m WHERE ${whereClause(filter)}`;
}

export function accountName(account: AccountRow | undefined): string {
  if (!account) return "";
  return account.customName || account.displayName || account.email;
}

// Gmail snippets keep HTML entities such as &#39; and &amp;.
export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}
