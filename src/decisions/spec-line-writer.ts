import type { ContractDecisionOption } from './authoring.js';

export interface SpecLinePacket {
  id: string;
  title: string;
  options: ContractDecisionOption[];
  origin?: string;
  change?: string;
}

export interface SpecLineChange {
  packet: SpecLinePacket;
  chosen: string;
  overrules?: { packet: SpecLinePacket; chosen: string };
}

export type SpecLineWriter = <T>(change: SpecLineChange, save: () => T) => T;

export function saveWithSpecLines<T>(
  writer: SpecLineWriter | undefined,
  change: SpecLineChange,
  save: () => T,
): T {
  if (writer) return writer(change, save);
  const packets = [change.packet, ...(change.overrules ? [change.overrules.packet] : [])];
  if (packets.some((packet) => packet.options.some((option) => option.spec_edits !== undefined))) {
    throw new Error(`${change.packet.id} writes spec lines. Answer it with paqad-ai decision.`);
  }
  return save();
}
