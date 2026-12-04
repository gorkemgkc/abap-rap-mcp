import type { AdtClient } from '../adt/client.js';
import {
  type CommunicationObjectType,
  communicationObjectAvailable,
  communicationObjectUnavailableMessage,
  getCommunicationScenario,
  getInboundService,
  getOutboundService,
} from '../adt/communication-objects.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';

export async function readCommunicationObject(
  client: AdtClient,
  type: CommunicationObjectType,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const name = String(args.name ?? '').trim();
  if (!name) return errorResult(`Missing required "name" parameter for SAPRead type=${type}.`);
  if (!communicationObjectAvailable(client.http, type)) {
    return errorResult(communicationObjectUnavailableMessage(type));
  }
  const info =
    type === 'SCO1'
      ? await getCommunicationScenario(client.http, client.safety, name)
      : type === 'SCO2'
        ? await getInboundService(client.http, client.safety, name)
        : await getOutboundService(client.http, client.safety, name);
  return textResult(toolJson(info));
}
