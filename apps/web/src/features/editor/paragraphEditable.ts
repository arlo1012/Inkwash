import { parseParagraphs } from '@inkwash/core';

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);

export function extractNodeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue ?? '';
  }
  if (!(node instanceof HTMLElement)) {
    let acc = '';
    node.childNodes.forEach((child) => {
      acc += extractNodeText(child);
    });
    return acc;
  }
  if (node.tagName === 'BR') {
    return '\n';
  }
  let out = '';
  node.childNodes.forEach((child) => {
    out += extractNodeText(child);
  });
  return out;
}

function collectBlocksFromNode(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = (node.nodeValue ?? '').replace(/\r\n/g, '\n');
    for (const part of raw.split(/\n+/)) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
    return;
  }
  if (!(node instanceof HTMLElement) || node.tagName === 'BR') return;

  const hasNestedBlock = Array.from(node.children).some((child) => BLOCK_TAGS.has(child.tagName));
  if (hasNestedBlock) {
    node.childNodes.forEach((child) => collectBlocksFromNode(child, out));
    return;
  }
  const text = extractNodeText(node).trim();
  if (text) out.push(text);
}

export function serializeEditableRoot(root: HTMLElement): string {
  const paras: string[] = [];
  root.childNodes.forEach((child) => collectBlocksFromNode(child, paras));
  return paras.join('\n\n');
}

export function createParagraphElement(text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  if (text) {
    p.textContent = text;
  } else {
    p.appendChild(document.createElement('br'));
  }
  return p;
}

export function populateEditableRoot(root: HTMLElement, rawText: string): void {
  const blocks = parseParagraphs(rawText.replace(/\r\n/g, '\n'));
  if (blocks.length === 0) {
    root.replaceChildren(createParagraphElement(''));
    return;
  }
  root.replaceChildren(...blocks.map((b) => createParagraphElement(b.text)));
}

export function placeCaretInNode(node: Node, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

export function placeCaretAtEnd(el: HTMLElement): void {
  const last = el.lastChild;
  if (last && last.nodeType === Node.TEXT_NODE) {
    placeCaretInNode(last, (last.nodeValue ?? '').length);
    return;
  }
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Inserts plain text into a paragraph-based contentEditable root, splitting multi-line
 * pastes into clean `<p>` elements while preserving caret position.
 */
export function pastePlainTextIntoEditable(editor: HTMLElement, rawPlain: string): void {
  const plain = rawPlain.replace(/\r\n/g, '\n');
  if (!plain) return;

  if (!plain.includes('\n')) {
    document.execCommand('insertText', false, plain);
    return;
  }

  const pastedParas = parseParagraphs(plain).map((b) => b.text);
  if (pastedParas.length === 0) return;

  const sel = window.getSelection();
  const isEditorEmpty = serializeEditableRoot(editor) === '';
  if (!sel || sel.rangeCount === 0 || isEditorEmpty) {
    const nodes = pastedParas.map((text) => createParagraphElement(text));
    editor.replaceChildren(...nodes);
    placeCaretAtEnd(nodes[nodes.length - 1]!);
    return;
  }

  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) {
    const nodes = pastedParas.map((text) => createParagraphElement(text));
    editor.append(...nodes);
    placeCaretAtEnd(nodes[nodes.length - 1]!);
    return;
  }

  range.deleteContents();
  let blockEl: Node | null = range.startContainer;
  while (blockEl && blockEl.parentNode !== editor) {
    blockEl = blockEl.parentNode;
  }

  if (!(blockEl instanceof HTMLElement)) {
    const nodes = pastedParas.map((text) => createParagraphElement(text));
    editor.append(...nodes);
    placeCaretAtEnd(nodes[nodes.length - 1]!);
    return;
  }

  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(blockEl);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const prefix = extractNodeText(beforeRange.cloneContents()).replace(/\n/g, '');

  const afterRange = document.createRange();
  afterRange.selectNodeContents(blockEl);
  afterRange.setStart(range.endContainer, range.endOffset);
  const suffix = extractNodeText(afterRange.cloneContents()).replace(/\n/g, '');

  const inserted: HTMLParagraphElement[] = [];
  if (pastedParas.length === 1) {
    inserted.push(createParagraphElement(`${prefix}${pastedParas[0]}${suffix}`));
  } else {
    inserted.push(createParagraphElement(`${prefix}${pastedParas[0]}`));
    for (let i = 1; i < pastedParas.length - 1; i += 1) {
      inserted.push(createParagraphElement(pastedParas[i]!));
    }
    inserted.push(createParagraphElement(`${pastedParas[pastedParas.length - 1]}${suffix}`));
  }

  const frag = document.createDocumentFragment();
  for (const p of inserted) frag.appendChild(p);
  blockEl.replaceWith(frag);

  const lastInserted = inserted[inserted.length - 1]!;
  const lastText = lastInserted.firstChild;
  const caretOffset =
    pastedParas.length === 1
      ? prefix.length + pastedParas[0]!.length
      : pastedParas[pastedParas.length - 1]!.length;
  if (lastText && lastText.nodeType === Node.TEXT_NODE) {
    placeCaretInNode(lastText, Math.min(caretOffset, (lastText.nodeValue ?? '').length));
  } else {
    placeCaretAtEnd(lastInserted);
  }
}
