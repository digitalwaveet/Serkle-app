export const postReportReasons = [
  { value: 'spam', label: 'Spam' },
  { value: 'inappropriate content', label: 'Inappropriate content' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate speech', label: 'Hate speech' },
  { value: 'other', label: 'Other' },
] as const;

export const myContentReportsKey = (userId: string) => ['content-reports', 'mine', userId] as const;
