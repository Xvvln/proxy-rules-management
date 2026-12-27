import type { RuleCategory } from '../contract.js';

// Insert between the two new neighbours. Only shift peers when their integer ranks have no gap.
export function priorityChanges(categories: RuleCategory[], index: number, step: 1 | -1 | 'top') {
  const others = categories.slice();
  const [item] = others.splice(index, 1);
  const position = step === 'top' ? 0 : index + step;
  const before = others[position - 1]?.sortOrder;
  const after = others[position]?.sortOrder;
  const rank =
    before === undefined
      ? after! - 1024
      : after === undefined
        ? before + 1024
        : Math.max(before + 1, Math.floor((before + after) / 2));
  const changes = [{ id: item.id, sortOrder: rank }];
  let next = rank;
  for (const peer of others.slice(position)) {
    if (peer.sortOrder! > next) break;
    changes.push({ id: peer.id, sortOrder: ++next });
  }
  return changes.reverse();
}
