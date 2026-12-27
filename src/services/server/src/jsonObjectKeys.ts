const isJsonWhitespace = (value: string | undefined): boolean =>
  value === ' ' || value === '\t' || value === '\n' || value === '\r';

const skipWhitespace = (raw: string, start: number): number => {
  let index = start;
  while (isJsonWhitespace(raw[index])) index += 1;
  return index;
};

const skipStringToken = (raw: string, start: number): number => {
  let index = start + 1;
  while (index < raw.length) {
    const value = raw[index];
    if (value === '"') return index + 1;
    if (value === '\\') {
      index += 1;
      if (raw[index] === 'u') index += 5;
      else index += 1;
      continue;
    }
    index += 1;
  }
  return raw.length;
};

const skipCompositeValue = (raw: string, start: number): number => {
  const opening = raw[start];
  const stack: string[] = [opening === '{' ? '}' : ']'];
  let index = start + 1;

  while (index < raw.length && stack.length > 0) {
    const value = raw[index];
    if (value === '"') {
      index = skipStringToken(raw, index);
      continue;
    }
    if (value === '{') stack.push('}');
    else if (value === '[') stack.push(']');
    else if (value === stack.at(-1)) stack.pop();
    index += 1;
  }

  return index;
};

const skipJsonValue = (raw: string, start: number): number => {
  const value = raw[start];
  if (value === '"') return skipStringToken(raw, start);
  if (value === '{' || value === '[') return skipCompositeValue(raw, start);

  let index = start;
  while (index < raw.length) {
    const current = raw[index];
    if (isJsonWhitespace(current) || current === ',' || current === '}' || current === ']') break;
    index += 1;
  }
  return index;
};

/**
 * Detect duplicate decoded member names in a syntactically valid top-level JSON object.
 *
 * The caller remains responsible for full JSON parsing and semantic validation. This scanner
 * exists only because JSON.parse() silently keeps the last occurrence of duplicate object keys.
 */
export const hasDuplicateTopLevelJsonObjectKeys = (raw: string): boolean => {
  let index = skipWhitespace(raw, 0);
  if (raw[index] !== '{') return false;
  index += 1;

  const memberNames = new Set<string>();
  while (index < raw.length) {
    index = skipWhitespace(raw, index);
    if (raw[index] === '}') return false;
    if (raw[index] !== '"') return false;

    const tokenStart = index;
    index = skipStringToken(raw, index);
    const token = raw.slice(tokenStart, index);
    let memberName: unknown;
    try {
      memberName = JSON.parse(token);
    } catch {
      return false;
    }
    if (typeof memberName !== 'string') return false;
    if (memberNames.has(memberName)) return true;
    memberNames.add(memberName);

    index = skipWhitespace(raw, index);
    if (raw[index] !== ':') return false;
    index = skipWhitespace(raw, index + 1);
    index = skipJsonValue(raw, index);
    index = skipWhitespace(raw, index);

    if (raw[index] === ',') {
      index += 1;
      continue;
    }
    if (raw[index] === '}') return false;
    return false;
  }

  return false;
};
