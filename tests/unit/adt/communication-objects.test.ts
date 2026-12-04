import { describe, expect, it } from 'vitest';
import {
  applyCommunicationDefinition,
  buildCommunicationCreateXml,
  communicationObjectUrl,
  needsCommunicationFollowUpSave,
  parseCommunicationScenario,
  parseCommunicationSource,
  parseOutboundService,
} from '../../../src/adt/communication-objects.js';

const SAMPLE_SCO1_XML = `<?xml version="1.0" encoding="utf-8"?><sco1:sco1 adtcore:name="ZTEST_CS" adtcore:type="SCO1" adtcore:description="Test Scenario" xmlns:sco1="http://www.sap.com/com/sco1" xmlns:adtcore="http://www.sap.com/adt/core"><adtcore:packageRef adtcore:name="ZTEST_GG"/><sco1:content><sco1:communicationScenarioID>ZTEST_CS</sco1:communicationScenarioID><sco1:communicationScenarioType>1</sco1:communicationScenarioType><sco1:scopeDependent>false</sco1:scopeDependent><sco1:scopeStatus>3</sco1:scopeStatus><sco1:scopeStatusText>On</sco1:scopeStatusText><sco1:containsInbound>false</sco1:containsInbound><sco1:containsOutbound>true</sco1:containsOutbound><sco1:allowedInstances>1</sco1:allowedInstances><sco1:allowCreateByKey>false</sco1:allowCreateByKey><sco1:ibBasicAuth>true</sco1:ibBasicAuth><sco1:ibX509Auth>false</sco1:ibX509Auth><sco1:ibOAuth2Auth>false</sco1:ibOAuth2Auth><sco1:obNoneAuth>false</sco1:obNoneAuth><sco1:obBasicAuth>true</sco1:obBasicAuth><sco1:obX509Auth>false</sco1:obX509Auth><sco1:obOAuth1Auth>false</sco1:obOAuth1Auth><sco1:obOAuth2Auth>true</sco1:obOAuth2Auth><sco1:obOAuth2ClientProfile>SAP_APS_COM_A4C_CSCN_SCP</sco1:obOAuth2ClientProfile><sco1:obOAuth2GrantType>0</sco1:obOAuth2GrantType><sco1:obOAuth2TargetPath/><sco1:inboundServices/><sco1:outboundServices><sco1:outboundService><sco1:outboundID>0001</sco1:outboundID><sco1:obsID>ZTEST_OB_REST</sco1:obsID><sco1:obsType>REST</sco1:obsType><sco1:obsTypeText>HTTP Service</sco1:obsTypeText><sco1:text>Test OB</sco1:text><sco1:isMandatory>false</sco1:isMandatory><sco1:supportsPing>true</sco1:supportsPing><sco1:defaultUrl/><sco1:isVirtual>false</sco1:isVirtual></sco1:outboundService></sco1:outboundServices><sco1:publishStatus>p</sco1:publishStatus></sco1:content></sco1:sco1>`;

const SAMPLE_SCO3_XML = `<?xml version="1.0" encoding="utf-8"?><sco3:sco3 adtcore:name="ZTEST_OB_REST" adtcore:type="SCO3" adtcore:description="Test Outbound" xmlns:sco3="http://www.sap.com/com/sco3" xmlns:adtcore="http://www.sap.com/adt/core"><adtcore:packageRef adtcore:name="ZTEST_GG"/><sco3:content><sco3:id>ZTEST_OB_REST</sco3:id><sco3:type>REST</sco3:type><sco3:scopeDependent>false</sco3:scopeDependent><sco3:urlPath>/api/v1/test</sco3:urlPath><sco3:serviceInterface/><sco3:rfcServiceID/><sco3:idocType/><sco3:idocMsgType/><sco3:desdSchema/><sco3:cotaId/><sco3:leadingBOType/><sco3:publishAPIHub>false</sco3:publishAPIHub></sco3:content></sco3:sco3>`;

describe('communication-objects (SCO1 / SCO3)', () => {
  it('builds lowercase encoded URLs for SCO1 and SCO3', () => {
    expect(communicationObjectUrl('SCO1', '/CUST/BP_CS')).toBe('/sap/bc/adt/aps/cloud/com/sco1/%2Fcust%2Fbp_cs');
    expect(communicationObjectUrl('SCO3', 'ZTEST_OB_REST')).toBe('/sap/bc/adt/aps/cloud/com/sco3/ztest_ob_rest');
  });

  it('parses SCO1 XML document', () => {
    const info = parseCommunicationScenario(SAMPLE_SCO1_XML);
    expect(info.name).toBe('ZTEST_CS');
    expect(info.package).toBe('ZTEST_GG');
    expect(info.publishStatus).toBe('p');
    expect(info.obOAuth2Auth).toBe(true);
    expect(info.outboundServices).toHaveLength(1);
    expect(info.outboundServices[0]?.obsID).toBe('ZTEST_OB_REST');
  });

  it('parses SCO3 XML document', () => {
    const info = parseOutboundService(SAMPLE_SCO3_XML);
    expect(info.name).toBe('ZTEST_OB_REST');
    expect(info.type).toBe('REST');
    expect(info.urlPath).toBe('/api/v1/test');
  });

  it('builds create XML for SCO1 and SCO3', () => {
    const sco1 = buildCommunicationCreateXml('SCO1', 'ZCS_TEST', 'ZTEST_GG', 'My Scenario', {});
    expect(sco1).toContain('xmlns:sco1="http://www.sap.com/com/sco1"');
    expect(sco1).toContain('adtcore:type="SCO1"');

    const sco3 = buildCommunicationCreateXml('SCO3', 'ZOB_TEST', 'ZTEST_GG', 'My Outbound', { type: 'REST' });
    expect(sco3).toContain('xmlns:sco3="http://www.sap.com/com/sco3"');
    expect(sco3).toContain('<sco3:type>REST</sco3:type>');
  });

  it('patches SCO1 outboundServices and SCO3 urlPath preserving untouched XML', () => {
    const patchedSco1 = applyCommunicationDefinition('SCO1', SAMPLE_SCO1_XML, {
      description: 'Updated Scenario',
      obBasicAuth: false,
      outboundServices: [{ obsID: 'ZNEW_OB_REST', obsType: 'REST', isMandatory: true }],
    });
    const parsed1 = parseCommunicationScenario(patchedSco1);
    expect(parsed1.description).toBe('Updated Scenario');
    expect(parsed1.obBasicAuth).toBe(false);
    expect(parsed1.outboundServices).toHaveLength(1);
    expect(parsed1.outboundServices[0]?.obsID).toBe('ZNEW_OB_REST');
    expect(parsed1.outboundServices[0]?.isMandatory).toBe(true);

    const patchedSco3 = applyCommunicationDefinition('SCO3', SAMPLE_SCO3_XML, {
      urlPath: '/api/v2/orders',
    });
    const parsed3 = parseOutboundService(patchedSco3);
    expect(parsed3.urlPath).toBe('/api/v2/orders');
    expect(parsed3.type).toBe('REST');
  });

  it('validates SCO3 type and detects follow-up save needs', () => {
    expect(() => parseCommunicationSource('SCO3', JSON.stringify({ type: 'INVALID' }))).toThrow(/Invalid SCO3 type/);
    const { definition } = parseCommunicationSource('SCO3', JSON.stringify({ type: 'REST', urlPath: '/test' }));
    expect(needsCommunicationFollowUpSave('SCO3', definition)).toBe(true);
  });
});
