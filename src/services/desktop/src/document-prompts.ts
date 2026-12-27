import type { DocumentDecision, DocumentQuestion } from './document-controller';

/** One awaited decision; closing/unmounting the prompt always resolves to Cancel. */
export class DocumentPrompts {
  private question: DocumentQuestion | null = null;
  private resolve: ((decision: DocumentDecision) => void) | null = null;
  private listeners = new Set<() => void>();
  getSnapshot = (): DocumentQuestion | null => this.question;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  ask = (question: DocumentQuestion): Promise<DocumentDecision> => {
    if (this.question) return Promise.resolve('cancel');
    return new Promise((resolve) => {
      this.question = question;
      this.resolve = resolve;
      this.listeners.forEach((listener) => listener());
    });
  };
  answer = (decision: DocumentDecision): void => {
    if (!this.question || !this.resolve) return;
    const resolve = this.resolve;
    const answer = this.question.decisions.includes(decision) ? decision : 'cancel';
    this.question = null;
    this.resolve = null;
    this.listeners.forEach((listener) => listener());
    resolve(answer);
  };
}
