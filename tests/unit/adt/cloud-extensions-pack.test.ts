import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyCommunicationDefinition,
  buildCommunicationCreateXml,
  parseInboundService,
} from '../../../src/adt/communication-objects.js';
import {
  buildOrMergeSfpfAffJson,
  buildSdActionInputXml,
  parseSdActionResultXml,
} from '../../../src/adt/form-objects.js';
import {
  buildHttpServiceCreateXml,
  httpServiceObjectUrl,
  parseHttpServiceXml,
} from '../../../src/adt/http-services.js';
import { iamObjectUrl, needsCloudIamFollowUpUpdate, parseCloudIamSource } from '../../../src/adt/iam-cloud.js';
import { isServerDrivenObjectType, SDO_REGISTRY } from '../../../src/adt/server-driven.js';
import { SERVICE_GENERATORS } from '../../../src/adt/service-generator.js';
import { buildUi5DeployAtomXml, buildZipBase64FromDirectory } from '../../../src/adt/ui5-repository.js';

describe('S/4HANA Cloud & RAP extension pack', () => {
  it('packs a UI5 directory into a valid PKZIP Base64 archive and builds OData Atom XML', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arc1-ui5-test-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>Fiori</body></html>', 'utf-8');
      writeFileSync(join(dir, 'manifest.json'), '{"sap.app":{"id":"ztest.app"}}', 'utf-8');
      const { base64, fileCount, totalBytes } = buildZipBase64FromDirectory(dir);
      expect(fileCount).toBe(2);
      expect(totalBytes).toBeGreaterThan(20);
      const buf = Buffer.from(base64, 'base64');
      // PKZIP local file header magic: 0x04034b50
      expect(buf.readUInt32LE(0)).toBe(0x04034b50);

      const xml = buildUi5DeployAtomXml({
        name: 'zmy_fiori_app',
        package: 'ztest_gg',
        description: 'My Fiori App',
        transport: 'C4AK900123',
        zipBase64: base64,
      });
      expect(xml).toContain('<d:Name>ZMY_FIORI_APP</d:Name>');
      expect(xml).toContain('<d:Package>ZTEST_GG</d:Package>');
      expect(xml).toContain('<d:TransportRequest>C4AK900123</d:TransportRequest>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses S/4HANA Cloud IAM (SIA1/SIA6/SIA7/SIA8/SIA9) source inputs and flags follow-up updates', () => {
    expect(iamObjectUrl('SIA6', 'ZAPP_EXT')).toBe('/sap/bc/adt/aps/cloud/iam/sia6/zapp_ext');
    const def = parseCloudIamSource(
      'SIA6',
      JSON.stringify({ appType: 'MBC', serviceBinding: 'zui_maint_o4', ui5AppId: 'zmy_bsp', publish: true }),
    );
    expect(def.appType).toBe('MBC');
    expect(def.serviceBinding).toBe('ZUI_MAINT_O4');
    expect(def.publish).toBe(true);
    expect(needsCloudIamFollowUpUpdate('SIA6', def)).toBe(true);

    expect(iamObjectUrl('SIA8', 'Z_BR_TEST')).toBe('/sap/bc/adt/aps/cloud/iam/sia8/z_br_test');
    const brtDef = parseCloudIamSource(
      'SIA8',
      JSON.stringify({ spaceId: 'z_sp_test', scopeDependent: false, publish: true }),
    );
    expect(brtDef.fioriSpaceId).toBe('Z_SP_TEST');
    expect(brtDef.scopeDependent).toBe(false);
    expect(brtDef.publish).toBe(true);
    expect(needsCloudIamFollowUpUpdate('SIA8', brtDef)).toBe(true);

    expect(iamObjectUrl('SIA9', 'Z_BR_TEST_0001')).toBe('/sap/bc/adt/aps/cloud/iam/sia9/z_br_test_0001');
    const assignDef = parseCloudIamSource(
      'SIA9',
      JSON.stringify({ businessRoleTemplateId: 'z_br_test', businessCatalogId: 'z_bc_test' }),
    );
    expect(assignDef.roleTemplateId).toBe('Z_BR_TEST');
    expect(assignDef.catalogId).toBe('Z_BC_TEST');
    expect(needsCloudIamFollowUpUpdate('SIA9', assignDef)).toBe(false);

    expect(iamObjectUrl('AUTH', 'ZAF_KEY')).toBe('/sap/bc/adt/aps/iam/auth/zaf_key');
    const authDef = parseCloudIamSource('AUTH', JSON.stringify({ dataElement: 'zde_key', checkTable: 'ztbl_key' }));
    expect(authDef.dataElement).toBe('ZDE_KEY');
    expect(authDef.checkTable).toBe('ZTBL_KEY');
    expect(needsCloudIamFollowUpUpdate('AUTH', authDef)).toBe(true);
    expect(needsCloudIamFollowUpUpdate('AUTH', parseCloudIamSource('AUTH', JSON.stringify({ dataElement: 'zde_key' })))).toBe(false);

    expect(iamObjectUrl('SUSO', 'ZAO_KEY')).toBe('/sap/bc/adt/aps/iam/suso/zao_key');
    const susoDef = parseCloudIamSource(
      'SUSO',
      JSON.stringify({ fields: ['actvt', 'zaf_key'], activities: ['01', '02', '03'] }),
    );
    expect(susoDef.authFields).toEqual([
      { name: 'ACTVT', activityField: true },
      { name: 'ZAF_KEY', activityField: false },
    ]);
    expect(susoDef.activities).toEqual([
      { code: '01', accessCategory: 'W' },
      { code: '02', accessCategory: 'W' },
      { code: '03', accessCategory: 'R' },
    ]);
    expect(needsCloudIamFollowUpUpdate('SUSO', susoDef)).toBe(true);

    expect(iamObjectUrl('SIA5', 'ZRF_KEY')).toBe('/sap/bc/adt/aps/cloud/iam/sia5/zrf_key');
    const sia5Def = parseCloudIamSource('SIA5', JSON.stringify({ authField: 'zaf_key', isRangeSupported: true }));
    expect(sia5Def.authField).toBe('ZAF_KEY');
    expect(sia5Def.isRangeSupported).toBe(true);
    expect(needsCloudIamFollowUpUpdate('SIA5', sia5Def)).toBe(true);

    expect(iamObjectUrl('SIA2', 'ZRT_KEY')).toBe('/sap/bc/adt/aps/cloud/iam/sia2/zrt_key');
    const sia2Def = parseCloudIamSource(
      'SIA2',
      JSON.stringify({ restrictionFields: ['zrf_key'], authObjects: ['zao_key'], publish: true }),
    );
    expect(sia2Def.restrictionFields).toEqual([{ fieldName: 'ZRF_KEY', sortOrder: '00' }]);
    expect(sia2Def.authObjects).toEqual(['ZAO_KEY']);
    expect(sia2Def.publish).toBe(true);
    expect(needsCloudIamFollowUpUpdate('SIA2', sia2Def)).toBe(true);

    const sia1Def = parseCloudIamSource('SIA1', JSON.stringify({ restrictions: ['zrt_key'], publish: true }));
    expect(sia1Def.restrictions).toEqual([{ id: 'ZRT_KEY', readAccess: true, writeAccess: true, f4Access: false }]);
    expect(needsCloudIamFollowUpUpdate('SIA1', sia1Def)).toBe(true);
  });

  it('supports SCO2 Inbound Service XML build, parse, and patch', () => {
    const createXml = buildCommunicationCreateXml('SCO2', 'ZIBS_HTTP', 'ZTEST_GG', 'Inbound Webhook', {
      ibsType: 'HTTP',
      srvcName: 'ZHTTP_WEBHOOK',
    });
    expect(createXml).toContain('xmlns:sco2="http://www.sap.com/com/sco2"');
    expect(createXml).toContain('<sco2:ibsType>HTTP</sco2:ibsType>');
    expect(createXml).toContain('<sco2:srvcName>ZHTTP_WEBHOOK</sco2:srvcName>');

    const patched = applyCommunicationDefinition('SCO2', createXml, { description: 'Updated Webhook' });
    const parsed = parseInboundService(patched);
    expect(parsed.name).toBe('ZIBS_HTTP');
    expect(parsed.ibsType).toBe('HTTP');
    expect(parsed.srvcName).toBe('ZHTTP_WEBHOOK');
    expect(parsed.description).toBe('Updated Webhook');
  });

  it('supports UCON HTTP service XML build and parse', () => {
    expect(httpServiceObjectUrl('ZHTTP_WEBHOOK')).toBe('/sap/bc/adt/ucon/httpservices/zhttp_webhook');
    const xml = buildHttpServiceCreateXml('zhttp_webhook', 'ztest_gg', 'Webhook Service', 'zcl_webhook_handler');
    const info = parseHttpServiceXml(xml);
    expect(info.name).toBe('ZHTTP_WEBHOOK');
    expect(info.package).toBe('ZTEST_GG');
    expect(info.handlerClass).toBe('ZCL_WEBHOOK_HANDLER');
  });

  it('registers NROB, SFPF, and SIAD in SDO_REGISTRY and smbc in SERVICE_GENERATORS', () => {
    expect(isServerDrivenObjectType('NROB')).toBe(true);
    expect(SDO_REGISTRY.NROB.href).toBe('/sap/bc/adt/numberranges/objects');
    expect(isServerDrivenObjectType('SFPF')).toBe(true);
    expect(SDO_REGISTRY.SFPF.href).toBe('/sap/bc/adt/formobjects/sfpf5f');
    expect(SDO_REGISTRY.SFPF.createType).toBe('SFPF/5F');
    expect(isServerDrivenObjectType('SIAD')).toBe(true);
    expect(SDO_REGISTRY.SIAD.href).toBe('/sap/bc/adt/aps/cloud/iam/siad');
    expect(SDO_REGISTRY.SIAD.createType).toBe('SIAD');
    expect(SERVICE_GENERATORS.smbc).toContain('smbc');
  });

  it('builds SFPF AFF JSON from shorthand + XDP file and round-trips SD action XML', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arc1-sfpf-test-'));
    try {
      const xdpPath = join(dir, 'form.xdp');
      const sampleXdp = '<?xml version="1.0" encoding="UTF-8"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"></xdp:xdp>';
      writeFileSync(xdpPath, sampleXdp, 'utf8');

      const parsed = buildOrMergeSfpfAffJson({
        name: 'ZGG_FORM',
        topLevelDescription: 'Customer Invoice Form',
        topLevelServiceDefinition: 'zgg_srv_form',
        rawSource: JSON.stringify({ layoutPath: xdpPath, reduceDataVolume: true }),
      });

      expect(parsed.affObject).toEqual({
        formatVersion: '1',
        header: {
          description: 'Customer Invoice Form',
          originalLanguage: 'en',
          abapLanguageVersion: 'cloudDevelopment',
        },
        generalInformation: {
          dataprovider: 'ZGG_SRV_FORM',
          fontEmbed: true,
          layoutMirroring: false,
          reduceDataVolume: true,
        },
      });
      expect(Buffer.from(parsed.layoutBase64!, 'base64').toString('utf8')).toBe(sampleXdp);

      const actionInputXml = buildSdActionInputXml({
        modelJson: parsed.affJson!,
        modelVersion: 'inactive',
        parameterJson: JSON.stringify({ file: parsed.layoutBase64 }),
      });
      expect(actionInputXml).toContain('<actions:actionInput');
      expect(actionInputXml).toContain('<actions:parameter>');
      expect(actionInputXml).toContain('key="model_version" value="inactive"');

      const innerJsonB64 = Buffer.from(JSON.stringify({ file: parsed.layoutBase64 }), 'utf8').toString('base64');
      const actionResultXml =
        `<?xml version="1.0" encoding="utf-8"?>` +
        `<actions:actionResult status="OK" xmlns:actions="http://www.sap.com/adt/actions">` +
        `<genericui:uiInfo xmlns:genericui="http://www.sap.com/adt/genericui">` +
        `<genericui:content><adtcore:content adtcore:type="application/vnd.sap.adt.serverdriven.content.v1+json" adtcore:encoding="base64" xmlns:adtcore="http://www.sap.com/adt/core">${innerJsonB64}</adtcore:content></genericui:content>` +
        `</genericui:uiInfo></actions:actionResult>`;

      const decoded = parseSdActionResultXml(actionResultXml);
      expect(decoded.status).toBe('OK');
      expect(decoded.fileText).toBe(sampleXdp);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
