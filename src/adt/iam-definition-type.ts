export const IAM_DEFINITIONS = {
  SIA1: { label: 'business catalog', operation: 'ReadBusinessCatalogDefinition', family: 'iam-catalog' },
  SIA2: { label: 'restriction type', operation: 'ReadRestrictionTypeDefinition', family: 'iam-restriction-type' },
  SIA5: { label: 'restriction field', operation: 'ReadRestrictionFieldDefinition', family: 'iam-restriction-field' },
  SIA6: { label: 'IAM app', operation: 'ReadIamAppDefinition', family: 'iam-app' },
  SIA7: {
    label: 'business catalog IAM app assignment',
    operation: 'ReadIamAssignmentDefinition',
    family: 'iam-assignment',
  },
  SIA8: {
    label: 'business role template',
    operation: 'ReadBusinessRoleTemplateDefinition',
    family: 'iam-role-template',
  },
  SIA9: {
    label: 'business role template catalog assignment',
    operation: 'ReadRoleTemplateCatalogAssignmentDefinition',
    family: 'iam-role-catalog-assignment',
  },
  SUSO: {
    label: 'authorization object',
    operation: 'ReadAuthorizationObjectDefinition',
    family: 'iam-auth-object',
  },
} as const;

export const LOCAL_IAM_CREATE_TYPES = [
  'SIA1',
  'SIA2',
  'SIA5',
  'SIA6',
  'SIA7',
  'SIA8',
  'SIA9',
  'SUSO',
  'AUTH',
] as const;
export type LocalIamCreateType = (typeof LOCAL_IAM_CREATE_TYPES)[number];

export const PUBLISHABLE_IAM_TYPES = ['SIA1', 'SIA2', 'SIA6', 'SIA8'] as const;
export type PublishableIamType = (typeof PUBLISHABLE_IAM_TYPES)[number];

export function isPublishableIamType(type: string): type is PublishableIamType {
  return PUBLISHABLE_IAM_TYPES.some((candidate) => candidate === type);
}

export function isLocalIamCreateType(type: string): type is LocalIamCreateType {
  return LOCAL_IAM_CREATE_TYPES.some((candidate) => candidate === type);
}

export type IamDefinitionType = keyof typeof IAM_DEFINITIONS;

export function isIamDefinitionType(type: string): type is IamDefinitionType {
  return Object.hasOwn(IAM_DEFINITIONS, type);
}

export function isIamDefinitionName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 120 && /^(?:\/[a-z0-9_]+\/)?[a-z0-9_$-]+$/i.test(name);
}

export function isIamCustomerName(name: unknown, limit: number): name is string {
  return typeof name === 'string' && name.length <= limit && /^(?:[ZY][A-Z0-9_]*|\/[A-Z0-9_]+\/[A-Z0-9_]+)$/.test(name);
}
