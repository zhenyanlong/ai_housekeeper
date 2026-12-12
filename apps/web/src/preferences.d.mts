export interface Preference<T extends string> {
  getSnapshot(): { value: T; temporary: boolean };
  subscribe(listener: () => void): () => void;
  select(value: T): void;
}

export function createPreference<T extends string>(key: string, choices: T[]): Preference<T>;
export function createPortraitPreference(): Preference<'chibi' | 'standard'>;
