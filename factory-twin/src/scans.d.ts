declare module "virtual:scans" {
  const scans: { name: string; file: string; placed: boolean; matrix_rowmajor: number[]; residual_m: { median: number; max: number } | null; b64: string }[];
  export default scans;
}
