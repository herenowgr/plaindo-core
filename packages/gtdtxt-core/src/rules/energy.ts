// SPDX-License-Identifier: MIT
export const energyLevels = [
  { context: 'lowenergy', label: 'Low' },
  { context: 'mediumenergy', label: 'Medium' },
  { context: 'highenergy', label: 'High' },
] as const;

export type EnergyContext = typeof energyLevels[number]['context'];

export function isEnergyContext(context: string): context is EnergyContext {
  return energyLevels.some((level) => level.context === context);
}
