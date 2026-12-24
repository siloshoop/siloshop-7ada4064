// A note is emailed to the customer only when a staff member wrote it. Sellers'
// notes are saved with the order and shown in the store, never sent by email,
// so a seller cannot put their own wording in a message sent in the store's name.
export const MAX_EMAIL_NOTE_LENGTH = 500;

export const emailNote = (requested: unknown, callerIsStaff: boolean): string => {
  if (!callerIsStaff || typeof requested !== "string") return "";
  return requested.trim().slice(0, MAX_EMAIL_NOTE_LENGTH);
};
