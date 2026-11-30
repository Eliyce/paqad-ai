import { HEARTBEAT_JSON_SCHEMA } from '@/health/heartbeat-liveness.js';
import { HUD_SNAPSHOT_JSON_SCHEMA } from '@/hud/snapshot-schema.js';
import {
  STAGE_EVIDENCE_SCHEMA,
  STAGE_EVIDENCE_SCHEMA_V1,
  STAGE_EVIDENCE_SCHEMA_V2,
} from '@/stage-evidence/schema.js';

import { COST_RECORD_SCHEMA, ESTIMATE_SCHEMA, FEATURE_SCHEMA } from './schema.js';

export const READ_SURFACE_SCHEMA_DIR = 'runtime/schemas/read-surface';
export const READ_SURFACE_SCHEMA_SUFFIX = '.schema.json';

type SchemaNode = Record<string, unknown>;

export interface ReadSurfaceSchema {
  name: string;
  file: string;
  schema: SchemaNode;
}

const SCHEMA_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);
const SCHEMA_KEYS = new Set([
  'items',
  'additionalProperties',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
]);
const SCHEMA_LIST_KEYS = new Set(['allOf', 'anyOf', 'oneOf']);

function isNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullOnly(value: unknown): boolean {
  return isNode(value) && value.type === 'null' && Object.keys(value).length === 1;
}

function withNull(node: SchemaNode): SchemaNode {
  const next: SchemaNode = { ...node };
  const type = next.type;
  next.type = Array.isArray(type)
    ? [...type.filter((entry) => entry !== 'null'), 'null']
    : [type, 'null'];
  if (Array.isArray(next.enum) && !next.enum.includes(null)) {
    next.enum = [...next.enum, null];
  }
  return next;
}

function canTakeNull(node: SchemaNode): boolean {
  return (typeof node.type === 'string' || Array.isArray(node.type)) && !('const' in node);
}

function collapseNullable(node: SchemaNode): SchemaNode {
  const options = node.anyOf;
  if (!Array.isArray(options) || options.length !== 2 || Object.keys(node).length !== 1) {
    return node;
  }
  const nullAt = options.findIndex(isNullOnly);
  if (nullAt === -1) return node;
  const other = options[1 - nullAt];
  return isNode(other) && canTakeNull(other) ? withNull(other) : node;
}

function applyNullable(node: SchemaNode): SchemaNode {
  if (node.nullable !== true) return node;
  const rest: SchemaNode = { ...node };
  delete rest.nullable;
  if (rest.type === 'null') return rest;
  if (Array.isArray(rest.anyOf) && rest.anyOf.some(isNullOnly)) return rest;
  if (canTakeNull(rest)) return withNull(rest);
  return { anyOf: [rest, { type: 'null' }] };
}

function toReaderNode(value: unknown): unknown {
  if (!isNode(value)) return value;
  const out: SchemaNode = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '$id') continue;
    if (key === 'additionalProperties' && child === false) continue;
    if (SCHEMA_MAP_KEYS.has(key) && isNode(child)) {
      out[key] = Object.fromEntries(
        Object.entries(child).map(([name, schema]) => [name, toReaderNode(schema)]),
      );
    } else if (SCHEMA_LIST_KEYS.has(key) && Array.isArray(child)) {
      out[key] = child.map(toReaderNode);
    } else if (SCHEMA_KEYS.has(key)) {
      out[key] = toReaderNode(child);
    } else {
      out[key] = child;
    }
  }
  return collapseNullable(applyNullable(out));
}

export function toReaderSchema(schema: object): SchemaNode {
  return toReaderNode(schema) as SchemaNode;
}

function versionGate(version: number) {
  return {
    type: 'object',
    required: ['schema_version'],
    properties: { schema_version: { const: version } },
  };
}

function stageEvidenceRowSchema(): SchemaNode {
  return {
    if: versionGate(1),
    then: STAGE_EVIDENCE_SCHEMA_V1,
    else: {
      if: versionGate(2),
      then: STAGE_EVIDENCE_SCHEMA_V2,
      else: STAGE_EVIDENCE_SCHEMA,
    },
  };
}

function published(name: string, title: string, source: string, schema: object): ReadSurfaceSchema {
  return {
    name,
    file: `${name}${READ_SURFACE_SCHEMA_SUFFIX}`,
    schema: {
      $id: `paqad://schemas/${name}.json`,
      title,
      description: `Generated from ${source} by scripts/build-read-surface-schemas.mjs. Do not edit by hand. Reader rules: READER-RULES.md beside this file.`,
      ...toReaderSchema(schema),
    },
  };
}

export function readSurfaceSchemas(): ReadSurfaceSchema[] {
  return [
    published(
      'cost',
      'Change cost (cost.json in a change bundle)',
      'src/feature-evidence/schema.ts COST_RECORD_SCHEMA',
      COST_RECORD_SCHEMA,
    ),
    published(
      'estimate',
      'Change estimate (estimate.json in a change bundle)',
      'src/feature-evidence/schema.ts ESTIMATE_SCHEMA',
      ESTIMATE_SCHEMA,
    ),
    published(
      'feature',
      'Change record (feature.json in a change bundle)',
      'src/feature-evidence/schema.ts FEATURE_SCHEMA',
      FEATURE_SCHEMA,
    ),
    published(
      'heartbeat',
      'Session heartbeat (.paqad/session/hud/<session>.live)',
      'src/health/heartbeat-liveness.ts HEARTBEAT_JSON_SCHEMA',
      HEARTBEAT_JSON_SCHEMA,
    ),
    published(
      'hud-snapshot',
      'HUD snapshot (.paqad/session/hud/<session>.json)',
      'src/hud/snapshot-schema.ts HUD_SNAPSHOT_JSON_SCHEMA',
      HUD_SNAPSHOT_JSON_SCHEMA,
    ),
    published(
      'stage-evidence',
      'Stage ledger row (one line of stage-evidence.jsonl in a change bundle)',
      'src/stage-evidence/schema.ts STAGE_EVIDENCE_SCHEMA, _V2 and _V1',
      stageEvidenceRowSchema(),
    ),
  ];
}

export function renderReadSurfaceSchema(entry: ReadSurfaceSchema): string {
  return `${JSON.stringify(entry.schema, null, 2)}\n`;
}
