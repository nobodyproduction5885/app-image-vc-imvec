import '@imagevc/editor-ui/styles.css';
import '@imagevc/editor-ui/merge.css';

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'ImageVC — Local Image Version Control',
  description:
    'Import an image, make non-destructive edits, commit revisions, create branches, compare changes, merge work, and export the result.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
