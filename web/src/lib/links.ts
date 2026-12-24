export type TextPart = { text: string; url: boolean };

export function splitLinks(text: string): TextPart[] {
  return text
    .split(/(https?:\/\/[^\s<>"'()（）「」、。]*[^\s<>"'()（）「」、。.,:;!?])/)
    .map((part, index) => ({ text: part, url: index % 2 === 1 }))
    .filter(part => part.text);
}
