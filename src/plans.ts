import free from './license-artifacts/free.json' with { type: 'json' };
import entry from './license-artifacts/entry.json' with { type: 'json' };
import pro from './license-artifacts/pro.json' with { type: 'json' };
import enterprise from './license-artifacts/enterprise.json' with { type: 'json' };

export const planArtifacts = { FREE: free, ENTRY: entry, PRO: pro, ENTERPRISE: enterprise };
export function planArtifact(plan: string) {
  return Object.hasOwn(planArtifacts, plan) ? planArtifacts[plan as keyof typeof planArtifacts] : null;
}
// Existing wire contract is numeric: zero denotes unlimited, manifest uses null.
export function planUserLimit(plan: string): number {
  const artifact = planArtifact(plan);
  if (!artifact) throw new Error('Unsupported license plan.');
  return artifact.limits.users ?? 0;
}
