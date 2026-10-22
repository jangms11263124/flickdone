/** Test policy snapshot. Production policy is supplied by trusted master data. */
export type Material = {
  code: string;
  name: string;
  active?: boolean;
  finishes_allowed: string[];
  sec_per_layer: Record<string, number>;
};
export type Policy = {
  policy_version: string;
  materials: Material[];
  finishes: { code: string; name: string; required?: boolean }[];
};
export type Aliases = {
  materials: Record<string, string[]>;
  finishes: Record<string, string[]>;
};
