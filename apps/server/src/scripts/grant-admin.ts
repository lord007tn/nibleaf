/**
 * Grant (or revoke) the platform admin role, which opens Server status in the
 * dashboard and the internal admin panel (apps/admin). This is the only way to
 * mint the first admin.
 *
 *   docker compose exec -T server /app/docker-entrypoint.sh grant-admin <email> [admin|user]
 *   pnpm --filter @nibleaf/server with-env ../../node_modules/.bin/tsx src/scripts/grant-admin.ts <email> [admin|user]
 */
import { prisma } from '@nibleaf/database';

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  const role = (process.argv[3] ?? 'admin').trim();
  if (!email || (role !== 'admin' && role !== 'user')) {
    process.stdout.write('Usage: grant-admin <email> [admin|user]\n');
    process.exit(1);
  }
  // Not `update`: its "no such record" would hide behind a database error.
  const { count } = await prisma.user.updateMany({ where: { email }, data: { role } });
  if (count === 0) {
    process.stdout.write(`No user found for ${email}\n`);
    process.exit(1);
  }
  process.stdout.write(`OK — ${email} is now "${role}"\n`);
  process.exit(0);
}

void main();
