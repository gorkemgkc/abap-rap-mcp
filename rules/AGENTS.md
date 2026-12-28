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

## S/4HANA Public Cloud IAM, Authorizations & Launchpad (No Eclipse ADT Required)
- Author the full IAM & Launchpad stack directly via `SAPWrite` (`create` / `update` / `delete`) and `SAPRead`:
  - `AUTH` (alias `AUTH_FIELD`): Authorization Field (`{"dataElement":"ZDE_...","checkTable?":"...","searchHelp?":"..."}`)
  - `SUSO`: Authorization Object (`{"fields":["ACTVT","ZAF_..."],"activities":["01","02","03"]}`)
  - `SIA5`: Restriction Field (`{"authField":"ZAF_...","isRangeSupported":true}`)
  - `SIA2`: Restriction Type (`{"restrictionFields":["ZRF_..."],"authObjects":["ZAO_..."],"publish":true}`)
  - `SIA6`: IAM App (`EXT` / `MBC` with `serviceBinding`, `ui5AppId`, `authorizations`, `restrictions`, `publish`)
  - `SIA1`: Business Catalog (with `restrictions` and `publish`), `SIA7`: Catalog–App Assignment, `SIA8`: Business Role Template, `SIA9`: Role–Catalog Assignment, `SIAD`: Role–Space Assignment, `UIST` / `UIPG` / `UIAD`: Launchpad Space, Page & App Descriptor.
- Trigger **Publish Locally** anytime on `SIA1`, `SIA2`, `SIA6`, or `SIA8` via `SAPActivate(action="publish_iam", type="SIA1", name="...")` (or `"publish": true` inside `SAPWrite`).
