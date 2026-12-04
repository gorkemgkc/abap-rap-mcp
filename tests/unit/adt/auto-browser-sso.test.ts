import { describe, expect, it } from 'vitest';
import {
  candidateSsoBrowsers,
  cookieBelongsToHost,
  isAutoSsoEnabled,
  ssoProfileDirName,
} from '../../../src/adt/auto-browser-sso.js';

describe('auto-browser-sso helpers', () => {
  it('enables auto SSO only when SAP_AUTO_SSO=true and SAP_PP_ENABLED!=true', () => {
    expect(isAutoSsoEnabled({ SAP_AUTO_SSO: 'true' })).toBe(true);
    expect(isAutoSsoEnabled({ SAP_AUTO_SSO: 'true', SAP_PP_ENABLED: 'true' })).toBe(false);
    expect(isAutoSsoEnabled({})).toBe(false);
  });

  it('sanitizes Windows profile directory names with ports', () => {
    expect(ssoProfileDirName('my123456.s4hana.cloud.sap:443', 'win32')).toBe('my123456.s4hana.cloud.sap_443');
  });

  it('matches host and parent domain cookies accurately', () => {
    expect(cookieBelongsToHost('.s4hana.cloud.sap', 'my123456.s4hana.cloud.sap')).toBe(true);
    expect(cookieBelongsToHost('my123456.s4hana.cloud.sap', 'my123456.s4hana.cloud.sap')).toBe(true);
    expect(cookieBelongsToHost('my654321.s4hana.cloud.sap', 'my123456.s4hana.cloud.sap')).toBe(false);
  });

  it('returns Windows browser candidates for Chrome and Edge', () => {
    const list = candidateSsoBrowsers('win32', {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    });
    expect(list).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(list).toContain('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  });
});
