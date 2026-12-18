/**
 * Email stored on an offline ticket.
 * The address typed in the away form wins. If that field is empty, the
 * visitor email already known to the page is used instead.
 */
export function visitorEmailForStart(away: boolean, offlineEmail: string, visitorEmail?: string): string | undefined {
  if (!away) return visitorEmail;
  const typed = offlineEmail.trim();
  const known = visitorEmail?.trim() ?? "";
  return typed || known || undefined;
}
