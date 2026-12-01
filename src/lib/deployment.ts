/**
 * True on the live site. VERCEL_ENV separates production from preview
 * deployments; NODE_ENV covers other hosts.
 */
export function isProductionDeployment(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  return vercelEnv ? vercelEnv === "production" : process.env.NODE_ENV === "production";
}
