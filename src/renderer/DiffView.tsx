/** The text of a diff, each line in its colour. */
export function DiffView({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <pre className="diff">
      {lines.map((l, i) => {
        let cls = '';
        if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ')) cls = 'meta';
        else if (l.startsWith('@@')) cls = 'hunk';
        else if (l.startsWith('+')) cls = 'add';
        else if (l.startsWith('-')) cls = 'del';
        return (
          <span key={i} className={cls}>
            {l || ' '}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}
