export interface SeedNodeInput { key: string; text: string; collapsed?: boolean; children?: SeedNodeInput[]; }
export const M1_KEYBOARD_TREE: SeedNodeInput[] = [
  { key: 'expandedParent', text: 'Expanded Parent', collapsed: false, children: [
    { key: 'leafAlpha', text: 'Alpha Beta' }, { key: 'emptyLeaf', text: '' },
  ] },
  { key: 'collapsedParent', text: 'Collapsed Parent', collapsed: true, children: [{ key: 'hiddenChild', text: 'Hidden Child' }] },
  { key: 'emptyParent', text: '', collapsed: false, children: [{ key: 'emptyParentChild', text: 'Must Survive' }] },
  { key: 'lastSibling', text: 'Last Sibling' },
];
