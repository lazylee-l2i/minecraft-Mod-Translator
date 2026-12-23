import { segmentText } from '../lib/placeholders';

export function HighlightedText({ text }: { text: string }) {
  return (
    <>
      {segmentText(text).map((seg, i) =>
        seg.placeholder ? (
          <mark className="ph" key={i} title="게임이 값으로 바꿔 넣는 자리표시자예요. 그대로 두세요.">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}
