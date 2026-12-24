// The answers of the AWS services that speak XML (EC2, RDS, load balancers, …), read as a plain tree.

export interface XmlNode { name: string; text: string; children: XmlNode[] }

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&amp;": "&" };
const decode = (value: string): string => value.replace(/&(?:lt|gt|quot|apos|amp);/g, (entity) => ENTITIES[entity]);
const SIGNS = Object.fromEntries(Object.entries(ENTITIES).map(([entity, sign]) => [sign, entity]));
/** A text the way it is written inside an element. */
export const encodeXml = (value: string): string => value.replace(/[<>"'&]/g, (sign) => SIGNS[sign]);

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "", text: "", children: [] };
  const open = [root];
  for (const [, closing, name, selfClosing, text] of source.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)[^>]*?(\/?)>|([^<]+)/g)) {
    const current = open[open.length - 1];
    if (text !== undefined) current.text += decode(text);
    else if (closing) open.pop();
    else {
      const node: XmlNode = { name, text: "", children: [] };
      current.children.push(node);
      if (!selfClosing) open.push(node);
    }
  }
  return root.children[0] ?? root;
}

/** The first element down a path of names. */
export function xmlAt(node: XmlNode, ...names: string[]): XmlNode | undefined {
  let current: XmlNode | undefined = node;
  for (const name of names) current = current?.children.find((child) => child.name === name);
  return current;
}

/** The text of the element down a path of names, "" when it is not there. */
export function xmlText(node: XmlNode, ...names: string[]): string {
  return xmlAt(node, ...names)?.text.trim() ?? "";
}

/** The entries of the list element down a path of names. */
export function xmlList(node: XmlNode, ...names: string[]): XmlNode[] {
  return xmlAt(node, ...names)?.children ?? [];
}
