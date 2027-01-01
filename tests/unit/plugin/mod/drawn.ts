type Props = Record<string, unknown>;

(globalThis as { React?: unknown }).React = {
  createElement: (type: unknown, props: Props | null, ...children: unknown[]) => ({
    type,
    props: { ...(props ?? {}), children },
  }),
};

export const ui = new Proxy({}, { get: (_target, name) => String(name) }) as never;

export interface Drawn {
  type: string;
  props: Props;
}

export function elements(node: unknown): Drawn[] {
  if (node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const element = node as Drawn;
  return [element, ...elements(element.props.children)];
}

export function texts(node: unknown): string[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  const { props } = node as Drawn;
  return [...(typeof props.alt === 'string' ? [`alt:${props.alt}`] : []), ...texts(props.children)];
}

export function byKey(node: unknown, key: string): Drawn | undefined {
  return elements(node).find((element) => element.props.key === key);
}
