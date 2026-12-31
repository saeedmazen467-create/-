/**
 * Automatically assigns or removes the customer role in the official Discord server
 * when a subscription is activated, renewed, expired, cancelled, or banned.
 */

export const DEFAULT_DISCORD_GUILD_ID = '967564709966524416';
export const DEFAULT_DISCORD_CUSTOMER_ROLE_ID = '1588238094484644065';

function getDiscordRoleConfig(): { token: string; guildId: string; roleId: string } | null {
  const token = process.env['DISCORD_BOT_TOKEN']?.trim() || '';
  const guildId = process.env['DISCORD_GUILD_ID']?.trim() || DEFAULT_DISCORD_GUILD_ID;
  const roleId = process.env['DISCORD_CUSTOMER_ROLE_ID']?.trim() || DEFAULT_DISCORD_CUSTOMER_ROLE_ID;
  if (!token || !/^\d{17,20}$/.test(guildId) || !/^\d{17,20}$/.test(roleId)) {
    return null;
  }
  return { token, guildId, roleId };
}

export async function assignDiscordCustomerRole(
  discordUserId: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (!/^\d{17,20}$/.test(discordUserId)) return { ok: false, reason: 'invalid user id' };
  const cfg = getDiscordRoleConfig();
  if (!cfg) return { ok: false, reason: 'DISCORD_BOT_TOKEN not configured' };

  try {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${cfg.guildId}/members/${discordUserId}/roles/${cfg.roleId}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bot ${cfg.token}`,
          'X-Audit-Log-Reason': encodeURIComponent('Q1 Host active subscription'),
        },
      },
    );
    if (res.ok || res.status === 204) return { ok: true };
    return { ok: false, reason: `discord assign role failed (${res.status})` };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'network error' };
  }
}

export async function removeDiscordCustomerRole(
  discordUserId: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (!/^\d{17,20}$/.test(discordUserId)) return { ok: false, reason: 'invalid user id' };
  const cfg = getDiscordRoleConfig();
  if (!cfg) return { ok: false, reason: 'DISCORD_BOT_TOKEN not configured' };

  try {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${cfg.guildId}/members/${discordUserId}/roles/${cfg.roleId}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bot ${cfg.token}`,
          'X-Audit-Log-Reason': encodeURIComponent('Q1 Host subscription ended'),
        },
      },
    );
    if (res.ok || res.status === 204 || res.status === 404) return { ok: true };
    return { ok: false, reason: `discord remove role failed (${res.status})` };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'network error' };
  }
}
