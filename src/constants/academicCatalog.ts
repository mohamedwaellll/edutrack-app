export type AcademicStageId = 'primary' | 'preparatory' | 'secondary';

export interface AcademicGradeOption {
  value: string;
  stage: AcademicStageId;
  numericLevel: number;
  en: string;
  ar: string;
}

export interface AcademicStageOption {
  id: AcademicStageId;
  en: string;
  ar: string;
  grades: AcademicGradeOption[];
}

export interface AcademicSubjectOption {
  value: string;
  en: string;
  ar: string;
}

export type RoomBoardType = 'whiteboard' | 'smartboard' | 'blackboard' | 'projector_board';

export const MAX_CAPACITY_LIMIT = 500;

export interface RoomBoardTypeOption {
  value: RoomBoardType;
  en: string;
  ar: string;
}

export type StudentStatusReasonCategory =
  | 'behavioral_fight'
  | 'repeated_exam_failure'
  | 'excessive_absence'
  | 'fee_nonpayment'
  | 'parent_request'
  | 'other';

export interface StatusReasonCategoryOption {
  value: StudentStatusReasonCategory;
  en: string;
  ar: string;
}

export const ACADEMIC_STAGES: AcademicStageOption[] = [
  {
    id: 'primary',
    en: 'Primary Stage',
    ar: 'المرحلة الابتدائية',
    grades: [
      { value: 'Primary 1', stage: 'primary', numericLevel: 1, en: 'Primary 1 (Grade 1)', ar: 'الصف الأول الابتدائي' },
      { value: 'Primary 2', stage: 'primary', numericLevel: 2, en: 'Primary 2 (Grade 2)', ar: 'الصف الثاني الابتدائي' },
      { value: 'Primary 3', stage: 'primary', numericLevel: 3, en: 'Primary 3 (Grade 3)', ar: 'الصف الثالث الابتدائي' },
      { value: 'Primary 4', stage: 'primary', numericLevel: 4, en: 'Primary 4 (Grade 4)', ar: 'الصف الرابع الابتدائي' },
      { value: 'Primary 5', stage: 'primary', numericLevel: 5, en: 'Primary 5 (Grade 5)', ar: 'الصف الخامس الابتدائي' },
      { value: 'Primary 6', stage: 'primary', numericLevel: 6, en: 'Primary 6 (Grade 6)', ar: 'الصف السادس الابتدائي' },
    ],
  },
  {
    id: 'preparatory',
    en: 'Preparatory Stage',
    ar: 'المرحلة الإعدادية',
    grades: [
      { value: 'Preparatory 1', stage: 'preparatory', numericLevel: 7, en: 'Preparatory 1 (Grade 7)', ar: 'الصف الأول الإعدادي' },
      { value: 'Preparatory 2', stage: 'preparatory', numericLevel: 8, en: 'Preparatory 2 (Grade 8)', ar: 'الصف الثاني الإعدادي' },
      { value: 'Preparatory 3', stage: 'preparatory', numericLevel: 9, en: 'Preparatory 3 (Grade 9)', ar: 'الصف الثالث الإعدادي' },
    ],
  },
  {
    id: 'secondary',
    en: 'Secondary Stage',
    ar: 'المرحلة الثانوية',
    grades: [
      { value: 'Secondary 1', stage: 'secondary', numericLevel: 10, en: 'Secondary 1 (Grade 10)', ar: 'الصف الأول الثانوي' },
      { value: 'Secondary 2', stage: 'secondary', numericLevel: 11, en: 'Secondary 2 (Grade 11)', ar: 'الصف الثاني الثانوي' },
      { value: 'Secondary 3', stage: 'secondary', numericLevel: 12, en: 'Secondary 3 (Grade 12)', ar: 'الصف الثالث الثانوي' },
    ],
  },
];

export const ALL_ACADEMIC_GRADES: AcademicGradeOption[] = ACADEMIC_STAGES.flatMap((s) => s.grades);

export const ACADEMIC_SUBJECTS: AcademicSubjectOption[] = [
  { value: 'Physics', en: 'Physics', ar: 'الفيزياء' },
  { value: 'Chemistry', en: 'Chemistry', ar: 'الكيمياء' },
  { value: 'Biology', en: 'Biology', ar: 'الأحياء' },
  { value: 'Mathematics', en: 'Mathematics', ar: 'الرياضيات' },
  { value: 'Science', en: 'Science', ar: 'العلوم' },
  { value: 'Arabic', en: 'Arabic', ar: 'اللغة العربية' },
  { value: 'English', en: 'English', ar: 'اللغة الإنجليزية' },
  { value: 'French', en: 'French', ar: 'اللغة الفرنسية' },
  { value: 'German', en: 'German', ar: 'اللغة الألمانية' },
  { value: 'Computer Science', en: 'Computer Science', ar: 'الحاسب الآلي' },
  { value: 'History', en: 'History', ar: 'التاريخ' },
  { value: 'Geography', en: 'Geography', ar: 'الجغرافيا' },
  { value: 'Philosophy', en: 'Philosophy & Logic', ar: 'الفلسفة والمنطق' },
  { value: 'Social Studies', en: 'Social Studies', ar: 'الدراسات الاجتماعية' },
  { value: 'General', en: 'General', ar: 'عام' },
];

export const ROOM_BOARD_TYPES: RoomBoardTypeOption[] = [
  { value: 'whiteboard', en: 'Whiteboard', ar: 'سبورة بيضاء' },
  { value: 'smartboard', en: 'Smart Board', ar: 'سبورة ذكية' },
  { value: 'blackboard', en: 'Blackboard', ar: 'سبورة سوداء' },
  { value: 'projector_board', en: 'Projector Screen', ar: 'شاشة بروجيكتور' },
];

export const STUDENT_STATUS_REASON_CATEGORIES: StatusReasonCategoryOption[] = [
  { value: 'behavioral_fight', en: 'Fight / Behavioral Violation', ar: 'مشاجرة / مخالفة سلوكية' },
  { value: 'repeated_exam_failure', en: 'Repeated Exam Failure', ar: 'رسوب متكرر في الامتحانات' },
  { value: 'excessive_absence', en: 'Excessive Absence', ar: 'غياب متكرر بدون عذر' },
  { value: 'fee_nonpayment', en: 'Fee Non-Payment', ar: 'عدم سداد المصروفات' },
  { value: 'parent_request', en: 'Parent Request', ar: 'بناءً على طلب ولي الأمر' },
  { value: 'other', en: 'Other Administrative Reason', ar: 'سبب إداري آخر' },
];

const GRADE_LABELS = new Map<string, number>([
  ['primary 1', 1],
  ['grade 1', 1],
  ['الصف الأول الابتدائي', 1],
  ['الاول الابتدائي', 1],
  ['أولى ابتدائي', 1],
  ['1', 1],
  ['primary 1 (grade 1)', 1],
  ['primary 2', 2],
  ['grade 2', 2],
  ['الصف الثاني الابتدائي', 2],
  ['الثاني الابتدائي', 2],
  ['تانية ابتدائي', 2],
  ['2', 2],
  ['primary 2 (grade 2)', 2],
  ['primary 3', 3],
  ['grade 3', 3],
  ['الصف الثالث الابتدائي', 3],
  ['الثالث الابتدائي', 3],
  ['تالتة ابتدائي', 3],
  ['3', 3],
  ['primary 3 (grade 3)', 3],
  ['primary 4', 4],
  ['grade 4', 4],
  ['الصف الرابع الابتدائي', 4],
  ['الرابع الابتدائي', 4],
  ['رابعة ابتدائي', 4],
  ['4', 4],
  ['primary 4 (grade 4)', 4],
  ['primary 5', 5],
  ['grade 5', 5],
  ['الصف الخامس الابتدائي', 5],
  ['الخامس الابتدائي', 5],
  ['خامسة ابتدائي', 5],
  ['5', 5],
  ['primary 5 (grade 5)', 5],
  ['primary 6', 6],
  ['grade 6', 6],
  ['الصف السادس الابتدائي', 6],
  ['السادس الابتدائي', 6],
  ['سادسة ابتدائي', 6],
  ['6', 6],
  ['primary 6 (grade 6)', 6],
  ['preparatory 1', 7],
  ['prep 1', 7],
  ['grade 7', 7],
  ['الصف الأول الإعدادي', 7],
  ['الاول الاعدادي', 7],
  ['أولى إعدادي', 7],
  ['7', 7],
  ['preparatory 1 (grade 7)', 7],
  ['preparatory 2', 8],
  ['prep 2', 8],
  ['grade 8', 8],
  ['الصف الثاني الإعدادي', 8],
  ['الثاني الاعدادي', 8],
  ['تانية إعدادي', 8],
  ['8', 8],
  ['preparatory 2 (grade 8)', 8],
  ['preparatory 3', 9],
  ['prep 3', 9],
  ['grade 9', 9],
  ['الصف الثالث الإعدادي', 9],
  ['الثالث الاعدادي', 9],
  ['تالتة إعدادي', 9],
  ['9', 9],
  ['preparatory 3 (grade 9)', 9],
  ['secondary 1', 10],
  ['sec 1', 10],
  ['grade 10', 10],
  ['الصف الأول الثانوي', 10],
  ['الاول الثانوي', 10],
  ['أولى ثانوي', 10],
  ['10', 10],
  ['secondary 1 (grade 10)', 10],
  ['secondary 2', 11],
  ['sec 2', 11],
  ['grade 11', 11],
  ['الصف الثاني الثانوي', 11],
  ['الثاني الثانوي', 11],
  ['تانية ثانوي', 11],
  ['11', 11],
  ['secondary 2 (grade 11)', 11],
  ['secondary 3', 12],
  ['sec 3', 12],
  ['grade 12', 12],
  ['الصف الثالث الثانوي', 12],
  ['الثالث الثانوي', 12],
  ['تالتة ثانوي', 12],
  ['12', 12],
  ['secondary 3 (grade 12)', 12],
]);

export function getNumericGradeLevel(grade: string | null | undefined): number | null {
  if (!grade) return null;
  const label = grade.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660));
  return GRADE_LABELS.get(label) ?? null;
}

export function getStageForGrade(grade: string | null | undefined): AcademicStageId | '' {
  const level = getNumericGradeLevel(grade);
  if (!level) return '';
  if (level <= 6) return 'primary';
  if (level <= 9) return 'preparatory';
  return 'secondary';
}

export function getGradesForStage(stage: AcademicStageId | ''): AcademicGradeOption[] {
  if (!stage) return ALL_ACADEMIC_GRADES;
  return ACADEMIC_STAGES.find((s) => s.id === stage)?.grades ?? ALL_ACADEMIC_GRADES;
}

export function formatGradeLabel(grade: string | null | undefined, lang: 'en' | 'ar'): string {
  if (!grade) return '';
  const exact = ALL_ACADEMIC_GRADES.find((g) => g.value.toLowerCase() === grade.trim().toLowerCase());
  if (exact) return exact[lang];
  const level = getNumericGradeLevel(grade);
  if (level && lang === 'ar') {
    const matched = ALL_ACADEMIC_GRADES.find((g) => g.numericLevel === level);
    if (matched) return `${matched.ar} (${grade})`;
  }
  return grade;
}

const SUBJECT_ALIAS_MAP: Record<string, string> = {
  physics: 'physics',
  'الفيزياء': 'physics',
  'فيزياء': 'physics',
  chemistry: 'chemistry',
  'الكيمياء': 'chemistry',
  'كيمياء': 'chemistry',
  biology: 'biology',
  'الأحياء': 'biology',
  'الاحياء': 'biology',
  'أحياء': 'biology',
  'احياء': 'biology',
  mathematics: 'mathematics',
  math: 'mathematics',
  maths: 'mathematics',
  'الرياضيات': 'mathematics',
  'رياضيات': 'mathematics',
  'رياضة': 'mathematics',
  'رياضه': 'mathematics',
  science: 'science',
  'العلوم': 'science',
  'علوم': 'science',
  arabic: 'arabic',
  'arabic language': 'arabic',
  'اللغة العربية': 'arabic',
  'اللغه العربيه': 'arabic',
  'عربي': 'arabic',
  'عربى': 'arabic',
  english: 'english',
  'english language': 'english',
  'اللغة الإنجليزية': 'english',
  'اللغة الانجليزية': 'english',
  'إنجليزي': 'english',
  'انجليزي': 'english',
  french: 'french',
  'french language': 'french',
  'اللغة الفرنسية': 'french',
  'اللغة الفرنسيه': 'french',
  'فرنساوي': 'french',
  'فرنسي': 'french',
  german: 'german',
  'german language': 'german',
  'اللغة الألمانية': 'german',
  'اللغة الالمانية': 'german',
  'ألماني': 'german',
  'الماني': 'german',
  'computer science': 'computer science',
  cs: 'computer science',
  ict: 'computer science',
  'الحاسب الآلي': 'computer science',
  'الحاسب الالي': 'computer science',
  'حاسب آلي': 'computer science',
  'كمبيوتر': 'computer science',
  history: 'history',
  'التاريخ': 'history',
  'تاريخ': 'history',
  geography: 'geography',
  'الجغرافيا': 'geography',
  'جغرافيا': 'geography',
  philosophy: 'philosophy',
  'philosophy & logic': 'philosophy',
  'الفلسفة والمنطق': 'philosophy',
  'الفلسفة': 'philosophy',
  'فلسفة': 'philosophy',
  'social studies': 'social studies',
  'الدراسات الاجتماعية': 'social studies',
  'دراسات اجتماعية': 'social studies',
  'دراسات': 'social studies',
  general: 'general',
  'عام': 'general',
};

/**
 * Normalizes English/Arabic subject names and common aliases into a canonical lowercase catalog key.
 */
export function normalizeAcademicSubject(subject: string | null | undefined): string | null {
  if (!subject) return null;
  const cleaned = subject.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  if (cleaned in SUBJECT_ALIAS_MAP) {
    return SUBJECT_ALIAS_MAP[cleaned];
  }
  const catalogMatch = ACADEMIC_SUBJECTS.find(
    (item) =>
      item.value.toLowerCase() === cleaned ||
      item.en.toLowerCase() === cleaned ||
      item.ar.toLowerCase() === cleaned
  );
  return catalogMatch ? catalogMatch.value.toLowerCase() : cleaned;
}

export function formatSubjectLabel(subject: string | null | undefined, lang: 'en' | 'ar'): string {
  if (!subject) return '';
  const key = normalizeAcademicSubject(subject);
  const match = ACADEMIC_SUBJECTS.find(
    (s) => s.value.toLowerCase() === subject.trim().toLowerCase() || (key !== null && s.value.toLowerCase() === key)
  );
  return match ? match[lang] : subject;
}

export function formatBoardTypeLabel(boardType: string | null | undefined, lang: 'en' | 'ar'): string {
  const normalized = (boardType || 'whiteboard').trim().toLowerCase();
  const match = ROOM_BOARD_TYPES.find((b) => b.value === normalized);
  return match ? match[lang] : ROOM_BOARD_TYPES[0][lang];
}

export function formatStatusReasonCategoryLabel(
  category: string | null | undefined,
  lang: 'en' | 'ar'
): string {
  if (!category) return '';
  const normalized = category.trim().toLowerCase();
  const match = STUDENT_STATUS_REASON_CATEGORIES.find((c) => c.value === normalized);
  return match ? match[lang] : category;
}
