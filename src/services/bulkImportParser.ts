import { getNumericGradeLevel } from '../constants/academicCatalog';
import type { TranslationKey } from '../i18n/translations';
import type { GroupClass, Student, Teacher } from '../types/database';
import type { RoomRecord } from './scheduleService';
import { normalizeArabicDigits, validateEgyptianMobilePhone } from '../utils/phoneValidation';

export type BulkImportEntityKind = 'students' | 'groups';
export type BulkImportRowStatus = 'ready' | 'review' | 'duplicate' | 'error';

export interface PreviewReasonItem {
  key: TranslationKey;
  vars?: Record<string, string | number>;
}

export interface ParsedGroupImportInput {
  row_number: number;
  name: string;
  grade_level: string;
  subject: string;
  capacity: number;
  teacher_email: string | null;
  room_name: string | null;
  schedule: string | null;
}

export interface GroupPreviewRow {
  rowNumber: number;
  status: BulkImportRowStatus;
  rawName: string;
  rawGradeLevel: string;
  rawSubject: string;
  rawCapacity: string;
  rawTeacherRef: string;
  rawRoomName: string;
  rawSchedule: string;
  reasons: PreviewReasonItem[];
  payload: ParsedGroupImportInput | null;
}

export interface ParsedStudentImportInput {
  row_number: number;
  full_name: string;
  student_code: string | null;
  grade_level: string;
  group_names: string[];
  parent_name: string | null;
  parent_phone: string | null;
  status: Student['status'];
  allow_possible_duplicate?: boolean;
}

export interface StudentPreviewRow {
  rowNumber: number;
  status: BulkImportRowStatus;
  rawFullName: string;
  rawStudentCode: string;
  rawGradeLevel: string;
  rawGroups: string;
  rawParentName: string;
  rawParentPhone: string;
  rawStatus: string;
  reasons: PreviewReasonItem[];
  payload: ParsedStudentImportInput | null;
}

export interface BulkImportPreviewResult<T> {
  fileName: string;
  fileType: 'csv' | 'xlsx';
  totalRows: number;
  readyRows: number;
  reviewRows?: number;
  duplicateRows: number;
  errorRows: number;
  rows: T[];
}

export const MAX_BULK_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_BULK_IMPORT_ROWS = 500;

function normalizeTextKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeHeaderToken(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\s_-]+/g, ' ');
}

function normalizePhoneComparisonKey(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const compact = normalizeArabicDigits(trimmed).replace(/[\s\-()]+/g, '');
  if (compact.startsWith('0020') && compact.length === 14) {
    return `0${compact.slice(4)}`;
  }
  if (compact.startsWith('+20') && compact.length === 13) {
    return `0${compact.slice(3)}`;
  }
  return compact;
}

function detectCsvDelimiter(firstLine: string): string {
  let commaCount = 0;
  let semiCount = 0;
  let tabCount = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commaCount += 1;
      else if (ch === ';') semiCount += 1;
      else if (ch === '\t') tabCount += 1;
    }
  }
  if (tabCount > commaCount && tabCount >= semiCount) return '\t';
  if (semiCount > commaCount) return ';';
  return ',';
}

export function parseCsvText(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.trim()) return [];

  const firstNewline = clean.indexOf('\n');
  const firstLine = firstNewline === -1 ? clean : clean.slice(0, firstNewline);
  const delimiter = detectCsvDelimiter(firstLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function indexToColumnLetters(index: number): string {
  let num = index + 1;
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

async function inflateRawBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress compressed .xlsx streams; please re-save as CSV.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      totalLen += value.byteLength;
    }
  }
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface ZipEntryRecord {
  name: string;
  compressionMethod: number;
  compressedData: Uint8Array;
}

async function readZipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // Locate End of Central Directory (0x06054b50)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid .xlsx archive (ZIP header not found).');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const records: ZipEntryRecord[] = [];
  const decoder = new TextDecoder('utf-8');
  let cursor = cdOffset;

  for (let i = 0; i < entryCount && cursor + 46 <= bytes.length; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      break;
    }
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const fileName = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = bytes.slice(dataStart, dataStart + compressedSize);
    records.push({ name: fileName.replace(/^\/+/, ''), compressionMethod, compressedData });
  }

  const out = new Map<string, Uint8Array>();
  for (const rec of records) {
    if (rec.compressionMethod === 0) {
      out.set(rec.name, rec.compressedData);
    } else if (rec.compressionMethod === 8) {
      out.set(rec.name, await inflateRawBytes(rec.compressedData));
    }
  }
  return out;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let combined = '';
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    strings.push(combined.trim());
  }
  return strings;
}

function resolveFirstSheetPath(entries: Map<string, Uint8Array>, decoder: TextDecoder): string | null {
  const workbookBytes = entries.get('xl/workbook.xml');
  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (workbookBytes && relsBytes) {
    const workbookXml = decoder.decode(workbookBytes);
    const relsXml = decoder.decode(relsBytes);
    const sheetMatch = /<sheet\b[^>]*r:id="([^"]+)"/i.exec(workbookXml);
    if (sheetMatch) {
      const targetRid = sheetMatch[1];
      const relRegex = /<Relationship\b([^>]+)\/?>/g;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(relsXml)) !== null) {
        const attrs = relMatch[1];
        const idMatch = /\bId="([^"]+)"/i.exec(attrs);
        const targetMatch = /\bTarget="([^"]+)"/i.exec(attrs);
        if (idMatch?.[1] === targetRid && targetMatch?.[1]) {
          const cleanTarget = targetMatch[1].replace(/^\/+/, '');
          const candidate = cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`;
          if (entries.has(candidate)) return candidate;
        }
      }
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) return key;
  }
  return null;
}

function parseWorksheetXml(sheetXml: string, sharedStrings: string[]): string[][] {
  const parsedRows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowInner = rowMatch[1];
    const rowCells: string[] = [];
    const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let sequentialCol = 0;

    while ((cellMatch = cellRegex.exec(rowInner)) !== null) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : sequentialCol;
      sequentialCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : 'n';

      let cellValue = '';
      if (cellType === 'inlineStr') {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(body)) !== null) {
          cellValue += decodeXmlEntities(tMatch[1]);
        }
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's' && /^\d+$/.test(rawVal)) {
          cellValue = sharedStrings[Number(rawVal)] ?? '';
        } else if (cellType === 'b') {
          cellValue = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else {
          cellValue = rawVal;
        }
      }

      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }
      rowCells[colIdx] = cellValue.trim();
    }

    if (rowCells.some((val) => val.length > 0)) {
      parsedRows.push(rowCells);
    }
  }

  return parsedRows;
}

export async function parseXlsxBuffer(buffer: ArrayBuffer): Promise<string[][]> {
  const decoder = new TextDecoder('utf-8');
  const entries = await readZipEntries(buffer);
  const sharedBytes = entries.get('xl/sharedStrings.xml');
  const sharedStrings = sharedBytes ? parseSharedStringsXml(decoder.decode(sharedBytes)) : [];
  const sheetPath = resolveFirstSheetPath(entries, decoder);
  if (!sheetPath) {
    throw new Error('No worksheet found inside .xlsx workbook.');
  }
  const sheetBytes = entries.get(sheetPath);
  if (!sheetBytes) {
    throw new Error('Unable to read worksheet XML inside .xlsx workbook.');
  }
  return parseWorksheetXml(decoder.decode(sheetBytes), sharedStrings);
}

export async function parseSpreadsheetFile(
  file: File
): Promise<{ rows: string[][]; fileType: 'csv' | 'xlsx' }> {
  if (file.size <= 0) {
    throw new Error('The selected file is empty.');
  }
  if (file.size > MAX_BULK_IMPORT_BYTES) {
    throw new Error('Spreadsheet file exceeds the 5 MB limit.');
  }

  const lowerName = file.name.trim().toLowerCase();
  if (lowerName.endsWith('.csv')) {
    const text = await file.text();
    const rows = parseCsvText(text);
    return { rows, fileType: 'csv' };
  }
  if (lowerName.endsWith('.xlsx')) {
    const buffer = await file.arrayBuffer();
    const rows = await parseXlsxBuffer(buffer);
    return { rows, fileType: 'xlsx' };
  }
  throw new Error('Unsupported file type. Please upload a .xlsx (Excel) or .csv file.');
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZipBlob(files: Array<{ name: string; content: string }>): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const crc = computeCrc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lView = new DataView(localHeader.buffer);
    lView.setUint32(0, 0x04034b50, true);
    lView.setUint16(4, 20, true);
    lView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lView.setUint16(8, 0, true); // Store (no compression)
    lView.setUint16(10, 0, true);
    lView.setUint16(12, 0, true);
    lView.setUint32(14, crc, true);
    lView.setUint32(18, dataBytes.length, true);
    lView.setUint32(22, dataBytes.length, true);
    lView.setUint16(26, nameBytes.length, true);
    lView.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cView = new DataView(centralHeader.buffer);
    cView.setUint32(0, 0x02014b50, true);
    cView.setUint16(4, 20, true);
    cView.setUint16(6, 20, true);
    cView.setUint16(8, 0x0800, true);
    cView.setUint16(10, 0, true);
    cView.setUint16(12, 0, true);
    cView.setUint16(14, 0, true);
    cView.setUint32(16, crc, true);
    cView.setUint32(20, dataBytes.length, true);
    cView.setUint32(24, dataBytes.length, true);
    cView.setUint16(28, nameBytes.length, true);
    cView.setUint16(30, 0, true);
    cView.setUint16(32, 0, true);
    cView.setUint16(34, 0, true);
    cView.setUint16(36, 0, true);
    cView.setUint32(38, 0, true);
    cView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, dataBytes);
    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(4, 0, true);
  eView.setUint16(6, 0, true);
  eView.setUint16(8, files.length, true);
  eView.setUint16(10, files.length, true);
  eView.setUint32(12, cdSize, true);
  eView.setUint32(16, offset, true);
  eView.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [...localParts, ...centralParts, eocd].map(
    (part) => part.buffer as ArrayBuffer
  );
  return new Blob(blobParts, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function buildXlsxFromRows(rows: string[][]): Blob {
  const sheetRowsXml = rows
    .map((cells, rowIdx) => {
      const rNum = rowIdx + 1;
      const cellsXml = cells
        .map((val, colIdx) => {
          const ref = `${indexToColumnLetters(colIdx)}${rNum}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join('');

  return buildStoredZipBlob([
    {
      name: '[Content_Types].xml',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="EduTrack" sheetId="1" r:id="rId1"/></sheets>' +
        '</workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<sheetData>${sheetRowsXml}</sheetData>` +
        '</worksheet>',
    },
  ]);
}

export function getTemplateRows(kind: BulkImportEntityKind): string[][] {
  if (kind === 'groups') {
    return [
      ['name', 'grade_level', 'subject', 'capacity', 'teacher_email', 'room_name', 'schedule'],
      ['Physics F2', 'Secondary 1', 'Physics', '30', 'teacher.demo@edutrack.local', 'Hall A', 'Sun - Wed: 04:00 PM - 06:00 PM'],
      ['Math M2', 'Secondary 1', 'Mathematics', '25', '', 'Lab B', 'Mon - Thu: 05:00 PM - 07:00 PM'],
    ];
  }
  return [
    ['full_name', 'student_code', 'grade_level', 'groups', 'parent_name', 'parent_phone', 'status'],
    ['Omar Khaled', 'ET-2001', 'Secondary 1', 'Physics Group F1 | Math Group M1', 'Khaled Mansour', '01012345678', 'active'],
    ['Salma Nabil', '', 'Secondary 1', 'Physics Group F1', 'Nabil Hassan', '01123456789', 'active'],
  ];
}

export function buildCsvTemplateBlob(kind: BulkImportEntityKind): Blob {
  const rows = getTemplateRows(kind);
  const csv = rows
    .map((cells) =>
      cells
        .map((c) => {
          const escaped = c.replace(/"/g, '""');
          return /[",;\n\t]/.test(escaped) ? `"${escaped}"` : escaped;
        })
        .join(',')
    )
    .join('\r\n');
  return new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
}

export function buildXlsxTemplateBlob(kind: BulkImportEntityKind): Blob {
  return buildXlsxFromRows(getTemplateRows(kind));
}

const GROUP_HEADER_ALIASES: Record<string, keyof ParsedGroupImportInput> = {
  name: 'name',
  'group name': 'name',
  'class name': 'name',
  group: 'name',
  class: 'name',
  'اسم المجموعه': 'name',
  المجموعه: 'name',
  'اسم الفصل': 'name',
  grade: 'grade_level',
  'grade level': 'grade_level',
  'الصف الدراسي': 'grade_level',
  الصف: 'grade_level',
  المرحله: 'grade_level',
  subject: 'subject',
  الماده: 'subject',
  capacity: 'capacity',
  السعه: 'capacity',
  'الحد الاقصي': 'capacity',
  teacher: 'teacher_email',
  'teacher email': 'teacher_email',
  'teacher name': 'teacher_email',
  المدرس: 'teacher_email',
  'ايميل المدرس': 'teacher_email',
  'بريد المدرس': 'teacher_email',
  room: 'room_name',
  'room name': 'room_name',
  القاعه: 'room_name',
  'اسم القاعه': 'room_name',
  schedule: 'schedule',
  الموعد: 'schedule',
  الجدول: 'schedule',
};

const STUDENT_HEADER_ALIASES: Record<string, keyof ParsedStudentImportInput | 'groups'> = {
  'full name': 'full_name',
  name: 'full_name',
  'student name': 'full_name',
  'اسم الطالب': 'full_name',
  الاسم: 'full_name',
  'الاسم بالكامل': 'full_name',
  'student code': 'student_code',
  code: 'student_code',
  id: 'student_code',
  'كود الطالب': 'student_code',
  الكود: 'student_code',
  'grade level': 'grade_level',
  grade: 'grade_level',
  'الصف الدراسي': 'grade_level',
  الصف: 'grade_level',
  groups: 'groups',
  'group names': 'groups',
  'group name': 'groups',
  group: 'groups',
  class: 'groups',
  classes: 'groups',
  المجموعه: 'groups',
  المجموعات: 'groups',
  'اسم المجموعه': 'groups',
  'parent name': 'parent_name',
  guardian: 'parent_name',
  'guardian name': 'parent_name',
  'اسم ولي الامر': 'parent_name',
  'ولي الامر': 'parent_name',
  'parent phone': 'parent_phone',
  phone: 'parent_phone',
  mobile: 'parent_phone',
  'رقم ولي الامر': 'parent_phone',
  'هاتف ولي الامر': 'parent_phone',
  'موبايل ولي الامر': 'parent_phone',
  الموبايل: 'parent_phone',
  status: 'status',
  الحاله: 'status',
};

function mapHeaderIndices<T extends string>(
  headerRow: string[],
  aliases: Record<string, T>
): Partial<Record<T, number>> {
  const result: Partial<Record<T, number>> = {};
  headerRow.forEach((rawHeader, idx) => {
    const token = normalizeHeaderToken(rawHeader);
    const mapped = aliases[token];
    if (mapped && result[mapped] === undefined) {
      result[mapped] = idx;
    }
  });
  return result;
}

export function buildGroupsImportPreview(params: {
  rawRows: string[][];
  fileName: string;
  fileType: 'csv' | 'xlsx';
  existingGroups: GroupClass[];
  teachers: Teacher[];
  rooms: RoomRecord[];
}): BulkImportPreviewResult<GroupPreviewRow> {
  const { rawRows, fileName, fileType, existingGroups, teachers, rooms } = params;
  if (rawRows.length <= 1) {
    return {
      fileName,
      fileType,
      totalRows: 0,
      readyRows: 0,
      duplicateRows: 0,
      errorRows: 0,
      rows: [],
    };
  }

  const colMap = mapHeaderIndices(rawRows[0], GROUP_HEADER_ALIASES);
  const existingGroupNames = new Set(existingGroups.map((g) => normalizeTextKey(g.name)));
  const seenInFile = new Set<string>();

  const dataRows = rawRows.slice(1, MAX_BULK_IMPORT_ROWS + 1);
  const previewRows: GroupPreviewRow[] = [];

  dataRows.forEach((cells, idx) => {
    const rowNumber = idx + 2;
    const rawName = (colMap.name !== undefined ? cells[colMap.name] : '')?.trim() ?? '';
    const rawGradeLevel =
      (colMap.grade_level !== undefined ? cells[colMap.grade_level] : '')?.trim() ?? '';
    const rawSubject = (colMap.subject !== undefined ? cells[colMap.subject] : '')?.trim() ?? '';
    const rawCapacity =
      (colMap.capacity !== undefined ? cells[colMap.capacity] : '')?.trim() ?? '';
    const rawTeacherRef =
      (colMap.teacher_email !== undefined ? cells[colMap.teacher_email] : '')?.trim() ?? '';
    const rawRoomName =
      (colMap.room_name !== undefined ? cells[colMap.room_name] : '')?.trim() ?? '';
    const rawSchedule =
      (colMap.schedule !== undefined ? cells[colMap.schedule] : '')?.trim() ?? '';

    const reasons: PreviewReasonItem[] = [];
    let isDuplicate = false;

    if (rawName.length < 2 || rawName.length > 120) {
      reasons.push({ key: 'bulkImportErrGroupName' });
    } else {
      const nameKey = normalizeTextKey(rawName);
      if (existingGroupNames.has(nameKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupGroupDb', vars: { name: rawName } });
      } else if (seenInFile.has(nameKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupGroupFile', vars: { name: rawName } });
      }
      seenInFile.add(nameKey);
    }

    if (!rawGradeLevel || getNumericGradeLevel(rawGradeLevel) === null) {
      reasons.push({ key: 'bulkImportErrGrade', vars: { grade: rawGradeLevel || '—' } });
    }

    const parsedCap = rawCapacity === '' ? 30 : Number(normalizeArabicDigits(rawCapacity));
    if (!Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 500) {
      reasons.push({ key: 'bulkImportErrCapacity' });
    }

    if (rawTeacherRef) {
      const tKey = normalizeTextKey(rawTeacherRef);
      const matchedTeacher = teachers.some(
        (t) => normalizeTextKey(t.email) === tKey || normalizeTextKey(t.full_name) === tKey
      );
      if (!matchedTeacher) {
        reasons.push({ key: 'bulkImportErrTeacherMissing', vars: { teacher: rawTeacherRef } });
      }
    }

    if (rawRoomName && Number.isInteger(parsedCap) && parsedCap >= 1) {
      const rKey = normalizeTextKey(rawRoomName);
      const matchedRoom = rooms.find((r) => r.is_active && normalizeTextKey(r.name) === rKey);
      if (matchedRoom && parsedCap > matchedRoom.capacity) {
        reasons.push({
          key: 'bulkImportErrRoomCapacity',
          vars: { room: matchedRoom.name, roomCap: matchedRoom.capacity, cap: parsedCap },
        });
      }
    }

    const status: BulkImportRowStatus =
      reasons.length === 0 ? 'ready' : isDuplicate && reasons.length === 1 ? 'duplicate' : 'error';

    previewRows.push({
      rowNumber,
      status,
      rawName,
      rawGradeLevel,
      rawSubject: rawSubject || 'General',
      rawCapacity: rawCapacity || '30',
      rawTeacherRef,
      rawRoomName,
      rawSchedule,
      reasons,
      payload:
        status === 'ready'
          ? {
              row_number: rowNumber,
              name: rawName,
              grade_level: rawGradeLevel,
              subject: rawSubject || 'General',
              capacity: parsedCap,
              teacher_email: rawTeacherRef || null,
              room_name: rawRoomName || null,
              schedule: rawSchedule || null,
            }
          : null,
    });
  });

  return {
    fileName,
    fileType,
    totalRows: previewRows.length,
    readyRows: previewRows.filter((r) => r.status === 'ready').length,
    reviewRows: 0,
    duplicateRows: previewRows.filter((r) => r.status === 'duplicate').length,
    errorRows: previewRows.filter((r) => r.status === 'error').length,
    rows: previewRows,
  };
}

export function buildStudentsImportPreview(params: {
  rawRows: string[][];
  fileName: string;
  fileType: 'csv' | 'xlsx';
  existingStudents: Student[];
  existingGroups: GroupClass[];
  rooms: RoomRecord[];
}): BulkImportPreviewResult<StudentPreviewRow> {
  const { rawRows, fileName, fileType, existingStudents, existingGroups, rooms } = params;
  if (rawRows.length <= 1) {
    return {
      fileName,
      fileType,
      totalRows: 0,
      readyRows: 0,
      reviewRows: 0,
      duplicateRows: 0,
      errorRows: 0,
      rows: [],
    };
  }

  const colMap = mapHeaderIndices(rawRows[0], STUDENT_HEADER_ALIASES);
  const existingCodes = new Set(existingStudents.map((s) => normalizeTextKey(s.student_code)));
  const existingNamePhones = new Set<string>();
  const existingUncodedEntries: Array<{
    nameKey: string;
    gradeNum: number | null;
    groupIds: Set<string>;
    groupNames: Set<string>;
  }> = [];

  for (const stu of existingStudents) {
    const phoneKey = normalizePhoneComparisonKey(stu.parent_phone);
    const stuNameKey = normalizeTextKey(stu.full_name);
    if (phoneKey) {
      existingNamePhones.add(`${stuNameKey}|${phoneKey}`);
    }
    const stuGroupIds = new Set<string>();
    const stuGroupNames = new Set<string>();
    if (stu.group_id) stuGroupIds.add(stu.group_id);
    if (stu.class_name) stuGroupNames.add(normalizeTextKey(stu.class_name));
    if (Array.isArray(stu.enrolled_groups)) {
      for (const eg of stu.enrolled_groups) {
        if (eg?.id) stuGroupIds.add(eg.id);
        if (eg?.name) stuGroupNames.add(normalizeTextKey(eg.name));
      }
    }
    existingUncodedEntries.push({
      nameKey: stuNameKey,
      gradeNum: getNumericGradeLevel(stu.grade_level),
      groupIds: stuGroupIds,
      groupNames: stuGroupNames,
    });
  }

  const seenCodesInFile = new Set<string>();
  const seenNamePhonesInFile = new Set<string>();
  const seenStudentGroupRowsInFile: Array<{
    nameKey: string;
    gradeNum: number;
    groupIds: Set<string>;
  }> = [];

  const groupsByKey = new Map<string, GroupClass>();
  const projectedEnrolledByGroupId = new Map<string, number>();
  const maxCapacityByGroupId = new Map<string, number>();

  for (const grp of existingGroups) {
    groupsByKey.set(normalizeTextKey(grp.name), grp);
    projectedEnrolledByGroupId.set(grp.id, grp.enrolled_count ?? 0);
    const grpCap = grp.capacity ?? 30;
    const linkedRoom = grp.room_id
      ? rooms.find((r) => r.id === grp.room_id)
      : rooms.find((r) => grp.room && normalizeTextKey(r.name) === normalizeTextKey(grp.room));
    const effectiveCap = linkedRoom ? Math.min(grpCap, linkedRoom.capacity) : grpCap;
    maxCapacityByGroupId.set(grp.id, effectiveCap);
  }

  const dataRows = rawRows.slice(1, MAX_BULK_IMPORT_ROWS + 1);
  const previewRows: StudentPreviewRow[] = [];

  dataRows.forEach((cells, idx) => {
    const rowNumber = idx + 2;
    const rawFullName =
      (colMap.full_name !== undefined ? cells[colMap.full_name] : '')?.trim() ?? '';
    const rawStudentCode =
      (colMap.student_code !== undefined ? cells[colMap.student_code] : '')?.trim() ?? '';
    const rawGradeLevel =
      (colMap.grade_level !== undefined ? cells[colMap.grade_level] : '')?.trim() ?? '';
    const rawGroups = (colMap.groups !== undefined ? cells[colMap.groups] : '')?.trim() ?? '';
    const rawParentName =
      (colMap.parent_name !== undefined ? cells[colMap.parent_name] : '')?.trim() ?? '';
    const rawParentPhone =
      (colMap.parent_phone !== undefined ? cells[colMap.parent_phone] : '')?.trim() ?? '';
    const rawStatusInput =
      (colMap.status !== undefined ? cells[colMap.status] : '')?.trim() ?? '';
    const cleanStatus = (rawStatusInput || 'active').toLowerCase();

    const reasons: PreviewReasonItem[] = [];
    let isDuplicate = false;

    if (rawFullName.length < 2 || rawFullName.length > 120) {
      reasons.push({ key: 'bulkImportErrStudentName' });
    }

    const stuGradeNum = getNumericGradeLevel(rawGradeLevel);
    if (!rawGradeLevel || stuGradeNum === null) {
      reasons.push({ key: 'bulkImportErrGrade', vars: { grade: rawGradeLevel || '—' } });
    }

    if (cleanStatus !== 'active' && cleanStatus !== 'suspended' && cleanStatus !== 'graduated') {
      reasons.push({ key: 'bulkImportErrStudentStatus', vars: { status: rawStatusInput } });
    }

    const phoneValidation = validateEgyptianMobilePhone(rawParentPhone, { required: false });
    if (!phoneValidation.valid) {
      reasons.push({ key: 'errInvalidEgyptianPhone' });
    }

    if (rawStudentCode) {
      const codeKey = normalizeTextKey(rawStudentCode);
      if (existingCodes.has(codeKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupCodeDb', vars: { code: rawStudentCode } });
      } else if (seenCodesInFile.has(codeKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupCodeFile', vars: { code: rawStudentCode } });
      }
      seenCodesInFile.add(codeKey);
    }

    const phoneKey = normalizePhoneComparisonKey(rawParentPhone);
    if (rawFullName.length >= 2 && phoneKey && phoneValidation.valid) {
      const pairKey = `${normalizeTextKey(rawFullName)}|${phoneKey}`;
      if (existingNamePhones.has(pairKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupStudentDb', vars: { name: rawFullName } });
      } else if (seenNamePhonesInFile.has(pairKey)) {
        isDuplicate = true;
        reasons.push({ key: 'bulkImportDupStudentFile', vars: { name: rawFullName } });
      }
      seenNamePhonesInFile.add(pairKey);
    }

    const groupNames = Array.from(
      new Set(
        rawGroups
          .split(/[|;+,،]/)
          .map((g) => g.trim())
          .filter((g) => g.length > 0)
      )
    );

    const matchedGroupObjects: GroupClass[] = [];
    if (groupNames.length === 0) {
      reasons.push({ key: 'bulkImportErrGroupRequired' });
    } else {
      for (const gName of groupNames) {
        const grp = groupsByKey.get(normalizeTextKey(gName));
        if (!grp) {
          reasons.push({ key: 'bulkImportErrGroupNotFound', vars: { group: gName } });
          continue;
        }
        if (grp.is_archived) {
          reasons.push({ key: 'bulkImportErrGroupArchived', vars: { group: grp.name } });
          continue;
        }
        matchedGroupObjects.push(grp);
        const grpGradeNum = getNumericGradeLevel(grp.grade_level);
        if (stuGradeNum !== null && grpGradeNum !== null && stuGradeNum !== grpGradeNum) {
          reasons.push({
            key: 'bulkImportErrGradeMismatch',
            vars: { studentGrade: rawGradeLevel, group: grp.name, groupGrade: grp.grade_level },
          });
        }
        if (cleanStatus === 'active') {
          const currentCount = projectedEnrolledByGroupId.get(grp.id) ?? 0;
          const cap = maxCapacityByGroupId.get(grp.id) ?? 30;
          if (currentCount >= cap) {
            reasons.push({
              key: 'bulkImportErrGroupFull',
              vars: { group: grp.name, cap },
            });
          }
        }
      }
    }

    let isPossibleDuplicate = false;
    if (
      !rawStudentCode &&
      !phoneKey &&
      rawFullName.length >= 2 &&
      stuGradeNum !== null &&
      matchedGroupObjects.length > 0 &&
      reasons.length === 0
    ) {
      const nameKey = normalizeTextKey(rawFullName);
      const matchesDbUncoded = existingUncodedEntries.some(
        (entry) =>
          entry.nameKey === nameKey &&
          entry.gradeNum === stuGradeNum &&
          matchedGroupObjects.some(
            (grp) => entry.groupIds.has(grp.id) || entry.groupNames.has(normalizeTextKey(grp.name))
          )
      );
      const matchesFileUncoded = seenStudentGroupRowsInFile.some(
        (entry) =>
          entry.nameKey === nameKey &&
          entry.gradeNum === stuGradeNum &&
          matchedGroupObjects.some((grp) => entry.groupIds.has(grp.id))
      );
      if (matchesDbUncoded) {
        isPossibleDuplicate = true;
        reasons.push({ key: 'bulkImportReviewPossibleDupDb', vars: { name: rawFullName } });
      } else if (matchesFileUncoded) {
        isPossibleDuplicate = true;
        reasons.push({ key: 'bulkImportReviewPossibleDupFile', vars: { name: rawFullName } });
      }
    }

    const status: BulkImportRowStatus =
      reasons.length === 0
        ? 'ready'
        : isDuplicate && reasons.every((r) => r.key.startsWith('bulkImportDup'))
          ? 'duplicate'
          : isPossibleDuplicate && reasons.every((r) => r.key.startsWith('bulkImportReview'))
            ? 'review'
            : 'error';

    if ((status === 'ready' || status === 'review') && stuGradeNum !== null && matchedGroupObjects.length > 0) {
      if (status === 'ready') {
        seenStudentGroupRowsInFile.push({
          nameKey: normalizeTextKey(rawFullName),
          gradeNum: stuGradeNum,
          groupIds: new Set(matchedGroupObjects.map((g) => g.id)),
        });
        if (cleanStatus === 'active') {
          for (const grp of matchedGroupObjects) {
            projectedEnrolledByGroupId.set(grp.id, (projectedEnrolledByGroupId.get(grp.id) ?? 0) + 1);
          }
        }
      }
    }

    previewRows.push({
      rowNumber,
      status,
      rawFullName,
      rawStudentCode,
      rawGradeLevel,
      rawGroups: groupNames.join(' | '),
      rawParentName,
      rawParentPhone,
      rawStatus: cleanStatus,
      reasons,
      payload:
        status === 'ready' || status === 'review'
          ? {
              row_number: rowNumber,
              full_name: rawFullName,
              student_code: rawStudentCode || null,
              grade_level: rawGradeLevel,
              group_names: matchedGroupObjects.map((g) => g.name),
              parent_name: rawParentName || null,
              parent_phone: rawParentPhone || null,
              status: cleanStatus as Student['status'],
              allow_possible_duplicate: status === 'review' ? false : undefined,
            }
          : null,
    });
  });

  return {
    fileName,
    fileType,
    totalRows: previewRows.length,
    readyRows: previewRows.filter((r) => r.status === 'ready').length,
    reviewRows: previewRows.filter((r) => r.status === 'review').length,
    duplicateRows: previewRows.filter((r) => r.status === 'duplicate').length,
    errorRows: previewRows.filter((r) => r.status === 'error').length,
    rows: previewRows,
  };
}
