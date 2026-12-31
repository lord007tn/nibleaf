import { optionalSetting, plainEmail } from './operator-settings.mjs';

// Auth and the API share one startup warning per process.
export const supportEmail = optionalSetting('SUPPORT_EMAIL', process.env.SUPPORT_EMAIL, plainEmail);
