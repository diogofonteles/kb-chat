/**
 * KBC-208 D2: the answers given offline that the server has taken, by the id the device gave
 * them, so a resend never grades a card twice.
 */
export interface StudyReceiptsPort {
  /** Takes the id for the person: false when it was already taken (by this or another call). */
  claim(person: string, id: string, at: string): boolean;
  /** Gives the id back when taking the answer failed for a reason worth trying again. */
  release(person: string, id: string): void;
}
