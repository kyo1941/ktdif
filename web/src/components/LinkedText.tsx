import { splitLinks } from '../lib/links';

export function LinkedText({ text }: { text: string }) {
  return splitLinks(text).map((part, index) => part.url
    ? <a key={index} href={part.text} target="_blank" rel="noreferrer">{part.text}</a>
    : part.text);
}
