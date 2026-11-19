export interface TranslationLanguageOption {
  name: string;
  code: string;
  rtl?: boolean;
}

export const SUPPORTED_TRANSLATION_LANGUAGES: TranslationLanguageOption[] = [
  { name: 'English', code: 'en' },
  { name: 'Spanish', code: 'es' },
  { name: 'French', code: 'fr' },
  { name: 'German', code: 'de' },
  { name: 'Portuguese', code: 'pt' },
  { name: 'Italian', code: 'it' },
  { name: 'Japanese', code: 'ja' },
  { name: 'Chinese (Simplified)', code: 'zh-CN' },
  { name: 'Chinese (Traditional)', code: 'zh-TW' },
  { name: 'Arabic', code: 'ar', rtl: true },
  { name: 'Hindi', code: 'hi' },
  { name: 'Yoruba', code: 'yo' },
  { name: 'Igbo', code: 'ig' },
  { name: 'Hausa', code: 'ha' },
  { name: 'Russian', code: 'ru' },
  { name: 'Korean', code: 'ko' },
  { name: 'Dutch', code: 'nl' },
  { name: 'Turkish', code: 'tr' },
  { name: 'Swahili', code: 'sw' },
];

export interface TranslateNoteRequestInput {
  title?: string;
  content?: string;
  checklistItems?: string[];
  targetLanguage: string;
}

export interface TranslateNoteResult {
  title: string;
  content: string;
  checklistItems: string[];
  targetLanguage: string;
  provider: 'gemini' | 'mymemory';
}

export function resolveTargetLanguage(raw: string): TranslationLanguageOption {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    throw new Error('targetLanguage is required');
  }
  const lower = cleaned.toLowerCase();
  const byExact = SUPPORTED_TRANSLATION_LANGUAGES.find(
    (l) => l.name.toLowerCase() === lower || l.code.toLowerCase() === lower
  );
  if (byExact) return byExact;

  const aliases: Record<string, string> = {
    zh: 'zh-CN',
    'zh-hans': 'zh-CN',
    'zh-hant': 'zh-TW',
    chinese: 'zh-CN',
    mandarin: 'zh-CN',
    pt_br: 'pt',
    'pt-br': 'pt',
    es_es: 'es',
    fr_fr: 'fr',
  };
  const aliasCode = aliases[lower];
  if (aliasCode) {
    const found = SUPPORTED_TRANSLATION_LANGUAGES.find((l) => l.code === aliasCode);
    if (found) return found;
  }

  return { name: cleaned, code: cleaned.slice(0, 12) };
}

function splitLongTextWithDelimiters(
  text: string,
  maxChunkChars: number
): Array<{ text: string; separatorAfter: string }> {
  if (!text) return [];
  if (text.length <= maxChunkChars) {
    return [{ text, separatorAfter: '' }];
  }

  // Split by blank-line paragraph boundaries first while preserving exact delimiters
  const rawParagraphs = text.split(/(\n{2,})/);
  const units: Array<{ text: string; separatorAfter: string }> = [];

  for (let i = 0; i < rawParagraphs.length; i += 2) {
    const para = rawParagraphs[i] ?? '';
    const sep = rawParagraphs[i + 1] ?? '';

    if (para.length <= maxChunkChars) {
      units.push({ text: para, separatorAfter: sep });
      continue;
    }

    // Paragraph exceeds maxChunkChars: split along single newlines
    const rawLines = para.split(/(\n)/);
    for (let j = 0; j < rawLines.length; j += 2) {
      const line = rawLines[j] ?? '';
      const lineSep = j + 1 < rawLines.length ? rawLines[j + 1] ?? '' : sep;

      if (line.length <= maxChunkChars) {
        units.push({ text: line, separatorAfter: lineSep });
        continue;
      }

      // Single line is very long: split on sentence or whitespace boundaries
      let cursor = 0;
      while (cursor < line.length) {
        let end = Math.min(cursor + maxChunkChars, line.length);
        if (end < line.length) {
          const slice = line.slice(cursor, end);
          const sentenceBreak = Math.max(
            slice.lastIndexOf('. '),
            slice.lastIndexOf('! '),
            slice.lastIndexOf('? '),
            slice.lastIndexOf('。'),
            slice.lastIndexOf('；')
          );
          const spaceBreak = slice.lastIndexOf(' ');
          if (sentenceBreak > maxChunkChars * 0.45) {
            end = cursor + sentenceBreak + 1;
          } else if (spaceBreak > maxChunkChars * 0.45) {
            end = cursor + spaceBreak + 1;
          }
        }
        const piece = line.slice(cursor, end);
        const isLast = end >= line.length;
        units.push({
          text: piece,
          separatorAfter: isLast ? lineSep : '',
        });
        cursor = end;
      }
    }
  }

  // Merge small adjacent units up to maxChunkChars so context is preserved
  const merged: Array<{ text: string; separatorAfter: string }> = [];
  let accText = '';
  let pendingSep = '';

  for (const unit of units) {
    const candidateLen =
      accText.length + (accText ? pendingSep.length : 0) + unit.text.length;
    if (accText && candidateLen > maxChunkChars) {
      merged.push({ text: accText, separatorAfter: pendingSep });
      accText = unit.text;
      pendingSep = unit.separatorAfter;
    } else {
      accText = accText ? `${accText}${pendingSep}${unit.text}` : unit.text;
      pendingSep = unit.separatorAfter;
    }
  }
  if (accText || pendingSep) {
    merged.push({ text: accText, separatorAfter: pendingSep });
  }

  return merged;
}

function safeParseJsonObject(raw: string): Record<string, any> {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(withoutFence);
  } catch {
    const firstBrace = withoutFence.indexOf('{');
    const lastBrace = withoutFence.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(withoutFence.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Translation response was not valid JSON');
  }
}

async function callGeminiTranslateChunk(params: {
  apiKey: string;
  targetLanguageName: string;
  title: string;
  content: string;
  checklistItems: string[];
}): Promise<{ title: string; content: string; checklistItems: string[] }> {
  const endpoint =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
      'User-Agent': 'aistudio-build',
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [
          {
            text: [
              `You are a precise translator. Translate the provided note fields accurately into ${params.targetLanguageName}.`,
              'Rules:',
              '- Preserve all line breaks, paragraph spacing, bullet symbols (•, -, *), numbering, emojis, and punctuation.',
              '- Do not summarize, truncate, omit, or add commentary.',
              '- If a field is empty, return an empty string for that field.',
              '- Keep checklistItems as an array with the exact same number of items in the same order.',
              '- Return valid JSON matching the schema.',
            ].join('\n'),
          },
        ],
      },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: JSON.stringify({
                targetLanguage: params.targetLanguageName,
                title: params.title,
                content: params.content,
                checklistItems: params.checklistItems,
              }),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            content: { type: 'STRING' },
            checklistItems: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
          },
          required: ['title', 'content', 'checklistItems'],
        },
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let errMsg = `Gemini translation request failed (${res.status})`;
    try {
      const parsedErr = JSON.parse(errText);
      if (parsedErr?.error?.message) {
        errMsg = parsedErr.error.message;
      }
    } catch {
      if (errText) errMsg = `${errMsg}: ${errText.slice(0, 160)}`;
    }
    const err: any = new Error(errMsg);
    err.status = res.status;
    throw err;
  }

  const gemJson = (await res.json()) as any;
  const rawText = gemJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const parsed = safeParseJsonObject(rawText);

  const translatedItems = Array.isArray(parsed.checklistItems)
    ? params.checklistItems.map((orig, i) =>
        parsed.checklistItems[i] !== undefined ? String(parsed.checklistItems[i]) : orig
      )
    : params.checklistItems;

  return {
    title: parsed.title !== undefined ? String(parsed.title) : params.title,
    content: parsed.content !== undefined ? String(parsed.content) : params.content,
    checklistItems: translatedItems,
  };
}

async function translateWithGemini(
  apiKey: string,
  targetLanguageName: string,
  title: string,
  content: string,
  checklistItems: string[]
): Promise<TranslateNoteResult> {
  const contentChunks = content ? splitLongTextWithDelimiters(content, 3400) : [];
  const checklistBatches: string[][] = [];
  for (let i = 0; i < checklistItems.length; i += 35) {
    checklistBatches.push(checklistItems.slice(i, i + 35));
  }

  let translatedTitle = title;
  let translatedContent = '';
  const translatedChecklist: string[] = [];

  if (contentChunks.length <= 1 && checklistBatches.length <= 1) {
    const single = await callGeminiTranslateChunk({
      apiKey,
      targetLanguageName,
      title,
      content,
      checklistItems,
    });
    return {
      ...single,
      targetLanguage: targetLanguageName,
      provider: 'gemini',
    };
  }

  // First call: translate title + first content chunk + first checklist batch
  const firstChunk = contentChunks[0]?.text ?? '';
  const firstBatch = checklistBatches[0] ?? [];
  const firstRes = await callGeminiTranslateChunk({
    apiKey,
    targetLanguageName,
    title,
    content: firstChunk,
    checklistItems: firstBatch,
  });
  translatedTitle = firstRes.title;
  if (contentChunks[0]) {
    translatedContent += firstRes.content + contentChunks[0].separatorAfter;
  }
  translatedChecklist.push(...firstRes.checklistItems);

  // Remaining content chunks
  for (let i = 1; i < contentChunks.length; i++) {
    const chunk = contentChunks[i];
    if (!chunk.text.trim()) {
      translatedContent += chunk.text + chunk.separatorAfter;
      continue;
    }
    const chunkRes = await callGeminiTranslateChunk({
      apiKey,
      targetLanguageName,
      title: '',
      content: chunk.text,
      checklistItems: [],
    });
    translatedContent += chunkRes.content + chunk.separatorAfter;
  }

  // Remaining checklist batches
  for (let i = 1; i < checklistBatches.length; i++) {
    const batch = checklistBatches[i];
    const batchRes = await callGeminiTranslateChunk({
      apiKey,
      targetLanguageName,
      title: '',
      content: '',
      checklistItems: batch,
    });
    translatedChecklist.push(...batchRes.checklistItems);
  }

  return {
    title: translatedTitle,
    content: content ? translatedContent : '',
    checklistItems: translatedChecklist,
    targetLanguage: targetLanguageName,
    provider: 'gemini',
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function myMemoryTranslateSegment(
  text: string,
  targetCode: string
): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) return text;

  const leadingWs = text.match(/^\s*/)?.[0] || '';
  const trailingWs = text.match(/\s*$/)?.[0] || '';
  const bulletMatch = trimmed.match(/^([•\-*]|\d+\.)\s+(.*)$/);
  const prefix = bulletMatch ? `${bulletMatch[1]} ` : '';
  const coreText = bulletMatch ? bulletMatch[2] : trimmed;

  if (!coreText.trim()) return text;

  const chunks = splitLongTextWithDelimiters(coreText, 400);
  let out = '';
  for (const chunk of chunks) {
    if (!chunk.text.trim()) {
      out += chunk.text + chunk.separatorAfter;
      continue;
    }

    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      chunk.text
    )}&langpair=${encodeURIComponent(`Autodetect|${targetCode}`)}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      throw new Error(`Translation service error (${res.status})`);
    }
    const data = (await res.json()) as any;
    const status = Number(data?.responseStatus || 200);
    const details = String(data?.responseDetails || '');
    if (status === 403 || data?.quotaFinished) {
      throw new Error(details || 'Translation daily quota reached. Please configure GEMINI_API_KEY.');
    }
    if (
      status !== 200 &&
      (details.toUpperCase().includes('DISTINCT LANGUAGES') ||
        details.toUpperCase().includes('SAME'))
    ) {
      out += chunk.text + chunk.separatorAfter;
      continue;
    }
    if (status !== 200 && !data?.responseData?.translatedText) {
      throw new Error(details || `Translation failed (${status})`);
    }
    const translated = decodeHtmlEntities(
      String(data?.responseData?.translatedText || chunk.text)
    );
    out += translated + chunk.separatorAfter;
  }

  return `${leadingWs}${prefix}${out}${trailingWs}`;
}

async function translateLineByLineMyMemory(
  text: string,
  targetCode: string
): Promise<string> {
  if (!text) return '';
  const lines = text.split('\n');
  const outLines: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      outLines.push(line);
    } else {
      outLines.push(await myMemoryTranslateSegment(line, targetCode));
    }
  }
  return outLines.join('\n');
}

async function translateWithMyMemory(
  langOption: TranslationLanguageOption,
  title: string,
  content: string,
  checklistItems: string[]
): Promise<TranslateNoteResult> {
  const translatedTitle = title.trim()
    ? await myMemoryTranslateSegment(title, langOption.code)
    : title;
  const translatedContent = content.trim()
    ? await translateLineByLineMyMemory(content, langOption.code)
    : content;

  const translatedChecklist: string[] = [];
  for (const item of checklistItems) {
    if (!item.trim()) {
      translatedChecklist.push(item);
    } else {
      translatedChecklist.push(await myMemoryTranslateSegment(item, langOption.code));
    }
  }

  return {
    title: translatedTitle,
    content: translatedContent,
    checklistItems: translatedChecklist,
    targetLanguage: langOption.name,
    provider: 'mymemory',
  };
}

export async function translateNoteContent(
  input: TranslateNoteRequestInput,
  options: { geminiApiKey?: string } = {}
): Promise<TranslateNoteResult> {
  const langOption = resolveTargetLanguage(input.targetLanguage);
  const title = String(input.title ?? '');
  const content = String(input.content ?? '');
  const checklistItems = Array.isArray(input.checklistItems)
    ? input.checklistItems.map((x) => String(x ?? ''))
    : [];

  const hasContent =
    title.trim().length > 0 ||
    content.trim().length > 0 ||
    checklistItems.some((c) => c.trim().length > 0);

  if (!hasContent) {
    const err: any = new Error(
      'Note is empty. Add a title, content, or checklist item before translating.'
    );
    err.status = 400;
    throw err;
  }

  const apiKey = String(options?.geminiApiKey || '').trim();
  if (apiKey) {
    try {
      return await translateWithGemini(
        apiKey,
        langOption.name,
        title,
        content,
        checklistItems
      );
    } catch (geminiErr: any) {
      // Fall back to real neural MT only if Gemini key fails or upstream is temporarily unavailable
      try {
        return await translateWithMyMemory(
          langOption,
          title,
          content,
          checklistItems
        );
      } catch {
        throw geminiErr;
      }
    }
  }

  return translateWithMyMemory(langOption, title, content, checklistItems);
}
