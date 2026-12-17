const LABEL_PALETTE = [
    '#24745f', '#b45309', '#1d4ed8', '#9333ea', '#be123c',
    '#0f766e', '#a16207', '#4338ca', '#047857', '#c2410c'
];

export function colorForLabel(label: string): string {
    let hash = 0;
    for (let i = 0; i < label.length; i++) {
        hash = ((hash << 5) - hash + label.charCodeAt(i)) | 0;
    }
    return LABEL_PALETTE[Math.abs(hash) % LABEL_PALETTE.length];
}
