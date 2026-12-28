import "server-only";
import { getDb } from "@/db/client";
import { redeemCodes } from "@/db/schema";
import { requireRateLimit } from "@/lib/rate-limit";
import { generateRedeemCode, hashRedeemCode } from "@/lib/redeem-codes";

export async function limitAdminRedeem(env: CloudflareEnv, userId: string, ip: string) {
  const byIp = await requireRateLimit({
    env,
    namespace: "admin:redeem-codes:ip",
    key: ip,
    limit: 80,
    windowMs: 60 * 60_000,
  });
  if (byIp) return byIp;

  return requireRateLimit({
    env,
    namespace: "admin:redeem-codes:user",
    key: userId,
    limit: 50,
    windowMs: 60 * 60_000,
  });
}

type IssueOptions = {
  batchId: string;
  scope: string;
  maxUses: number;
  expiresAt: Date | null;
} & ({ requestId: string; count: 1 } | { requestId?: never; count: number });

// The caller has already authenticated the admin and checked rate limits.
export async function issueRedeemCodes(
  env: CloudflareEnv,
  createdBy: string,
  options: IssueOptions,
) {
  const { batchId, scope, maxUses, expiresAt, requestId } = options;
  const codes = Array.from({ length: options.count }, generateRedeemCode);
  const rows = await Promise.all(codes.map(async (code) => ({
    id: requestId ? `mcp-${requestId}` : crypto.randomUUID(),
    codeHash: await hashRedeemCode(env, code),
    batchId,
    entitlementScope: scope,
    maxUses,
    expiresAt,
    createdBy,
  })));

  const insert = getDb(env).insert(redeemCodes).values(rows);
  if (requestId) {
    // The primary key arbitrates concurrent retries. Never replay a plaintext code.
    const result = await insert.onConflictDoNothing({ target: redeemCodes.id }).run();
    if (!result.meta.changes) return null;
  } else {
    await insert;
  }
  return { batchId, scope, maxUses, expiresAt: expiresAt?.toISOString() ?? null, codes };
}
