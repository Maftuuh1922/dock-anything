import type * as React from 'react';
import type { DocumentMode } from '../../types/index';

export interface DockEditorProps {
  src?: string;
  document?: ArrayBuffer | Uint8Array | Blob | File;
  theme?: 'modern' | 'dark' | 'classic';
  mode?: DocumentMode;
  locale?: 'en' | 'id';
  author?: string;
  fileName?: string;
  standalone?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onReady?: (editor: any) => void;
  onChange?: (detail: any, editor: any) => void;
  onSave?: (detail: any, editor: any) => void;
  onModeChange?: (detail: any, editor: any) => void;
}

export declare const DockEditor: React.FC<DockEditorProps>;
export declare function useDockEditor(): {
  editor: any | null;
  doc: any | null;
  onReady: (inst: any) => void;
  exportDocx: () => Promise<Uint8Array> | null;
  exportMarkdown: () => string;
  setMode: (mode: DocumentMode) => void;
  setTheme: (theme: 'modern' | 'dark' | 'classic') => void;
};
export default DockEditor;
