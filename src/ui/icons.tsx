import type { ReactNode } from "react";

const I = ({ children, fill = false, size = 20 }: { children: ReactNode; fill?: boolean; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const Chat = () => <I><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" /></I>;
export const Clock = () => <I><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></I>;
export const Info = () => <I><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></I>;
export const Chart = () => <I><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></I>;
export const Palette = () => <I><path d="M12 3a9 9 0 100 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.7-1.6 1.6-1.6H17a4 4 0 004-4c0-4-4-8.3-9-8.3zM7.5 12a1 1 0 110-2 1 1 0 010 2zm3-4a1 1 0 110-2 1 1 0 010 2zm4 0a1 1 0 110-2 1 1 0 010 2z" /></I>;
export const Cube = () => <I><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12L4 7.5" /></I>;
export const Route = () => <I><path d="M6 4v8a4 4 0 004 4h4M18 20v-8a4 4 0 00-4-4h-4M6 4l-2 2m2-2l2 2m10 14l-2-2m2 2l2-2" /></I>;
export const Multi = () => <I><rect x="3" y="4" width="8" height="16" rx="2" /><rect x="13" y="4" width="8" height="16" rx="2" /></I>;
export const Plus = () => <I size={18}><path d="M12 5v14M5 12h14" /></I>;
export const Search = () => <I size={18}><circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" /></I>;
export const Send = () => <I size={22}><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" /></I>;
export const Stop = () => <I size={20} fill><rect x="6" y="6" width="12" height="12" rx="2.5" /></I>;
export const Trash = () => <I size={16}><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></I>;
export const Bolt = () => <I size={16} fill><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" /></I>;
export const Globe = () => <I size={20}><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" /></I>;
export const Spark = () => (
  <I size={22} fill>
    <path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4L12 2z" />
    <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" opacity=".7" />
  </I>
);
export const Code = () => <I size={20}><path d="M16 18l6-6-6-6M8 6l-6 6 6 6" /></I>;
export const Doc = () => <I size={20}><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></I>;
export const Pen = () => <I size={20}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4L16.5 3.5z" /></I>;
export const Min = () => <I size={16}><path d="M5 12h14" /></I>;
export const Max = () => <I size={14}><rect x="5" y="5" width="14" height="14" rx="1" /></I>;
export const Close = () => <I size={16}><path d="M6 6l12 12M18 6L6 18" /></I>;
export const Gear = () => (
  <I>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
  </I>
);
export const Mic = () => <I size={20}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></I>;
export const Speaker = () => <I size={20}><path d="M11 5L6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" /></I>;
export const Image = () => <I size={20}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 9" /></I>;
export const Wave = () => <I size={20}><path d="M3 12h2M7 8v8M11 4v16M15 8v8M19 10v4M21 12h0" /></I>;
export const Bot = () => <I size={20}><rect x="4" y="8" width="16" height="11" rx="3" /><path d="M12 4v4M9 13h.01M15 13h.01M9 16h6" /></I>;
export const Pin = () => <I size={16}><path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" /></I>;
export const Dots = () => <I size={18} fill><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></I>;

export const Book = () => <I><path d="M4 19.5A2.5 2.5 0 016.5 17H20V3H6.5A2.5 2.5 0 004 5.5v14zM4 19.5A2.5 2.5 0 006.5 22H20v-5" /></I>;
