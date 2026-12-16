# ABAP Cloud & SAP RAP Plugin Guidelines (`abap-rap-mcp`)

## Multi-System Routing & Hot-Reload (`~/.abap-rap-mcp/systems.json`)
- Call `SAPManage(action="systems")` to inspect configured SAP systems, URLs, clients, and per-system `allowedPackages`.
- Always pass the target `system` alias on MCP tool calls when multiple SAP systems are configured and no `defaultSystem` is set.
- Adding a new SAP system or updating `allowedPackages` in `~/.abap-rap-mcp/systems.json` hot-reloads automatically on the very next tool call without restarting the MCP server.
- For browser SSO systems (`SAP_AUTO_SSO=true`), never invoke shell cookie scripts manually; call `SAPManage(action="login", system="<alias>")` or any MCP tool to trigger the foreground browser SSO login window automatically.

## SAP S/4HANA Public Cloud & RAP Guardrails
- Target `cloudDevelopment` (ABAP for Cloud Development, Tier 1 Clean Core) on BTP ABAP Environment and S/4HANA Public Cloud systems: use released C1 CDS views/APIs and RAP EML (`READ ENTITIES OF`, `MODIFY ENTITIES OF`, `COMMIT ENTITIES`), never unreleased standard tables or legacy BAPIs.
- **Pre-change release check**: Before altering key fields, types, or signatures of an existing custom (`Z*` / `Y*`) repository object, check its release state with `SAPRead(type="API_STATE")`.
- **Post-activation ATC check**: After activating created or modified ABAP/CDS/RAP objects (`SAPActivate`), run `SAPDiagnose(action="atc")` on the affected objects and resolve any Priority 1 / Priority 2 findings.
