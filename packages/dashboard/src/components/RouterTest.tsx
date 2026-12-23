import { useState } from 'react';

interface RouterTestResult {
  scores: Array<{ dimension: string; score: number; weight: number; weighted: number }>;
  rawScore: number;
  confidence: number;
  tier: string;
  method?: string;
  selectedModel: string;
}

interface RouterTestProps {
  onTest: (prompt: string) => Promise<RouterTestResult | { error: string }>;
}

export const METHOD_WORDS: Record<string, string> = {
  semantic: 'Meaning match',
  fallback: 'Keyword backup',
  heuristic: 'Keyword backup',
  structural: 'Fixed rule',
};

export const RouterTest = ({ onTest }: RouterTestProps) => {
  const [prompt, setPrompt] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<RouterTestResult | null>(null);

  const [error, setError] = useState<string | null>(null);

  const handleTest = async () => {
    if (!prompt.trim()) return;
    setTesting(true);
    setResult(null);
    setError(null);
    try {
      const res = await onTest(prompt.trim());
      if ('error' in res) setError(res.error);
      else setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="tile">
      <h3 className="scard__title">Test the router</h3>
      <p className="scard__desc">See which tier and model a message would get.</p>

      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        rows={3}
        placeholder="Enter a test prompt..."
        aria-label="Test prompt"
        className="glass-textarea w-full resize-y mb-3"
      />

      <button
        type="button"
        onClick={handleTest}
        disabled={testing || !prompt.trim()}
        className="btn btn--primary btn--sm"
      >
        {testing ? 'Testing...' : 'Test'}
      </button>

      {error && <p className="note--bad mt-3 break-words">Test failed: {error}</p>}

      {result && (
        <div className="mt-3 space-y-3">
          <div className="rows">
            <ResultRow label="Tier" value={result.tier} />
            <ResultRow label="Model" value={result.selectedModel} />
            {result.method && <ResultRow label="Decided by" value={METHOD_WORDS[result.method] ?? result.method} />}
            <ResultRow label="Score" value={result.rawScore.toFixed(3)} />
            <ResultRow label="Confidence" value={`${(result.confidence * 100).toFixed(0)}%`} />
          </div>

          {/* Keyword backup scores: present only when the backup decided */}
          {result.scores.length > 0 && (<div className="overflow-x-auto">
            <h4 className="flabel">Keyword backup scores</h4>
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className="py-1 text-left">Signal</th>
                  <th className="py-1 text-right">Score</th>
                  <th className="py-1 text-right">Weight</th>
                  <th className="py-1 text-right">Weighted</th>
                </tr>
              </thead>
              <tbody>
                {result.scores.map((s) => (
                  <tr key={s.dimension} className="border-t border-ui/[0.06]">
                    <td className="py-1 text-ui/70 break-words">{s.dimension}</td>
                    <td className="py-1 text-ui/55 text-right font-mono">{s.score.toFixed(3)}</td>
                    <td className="py-1 text-ui/40 text-right font-mono">{s.weight.toFixed(2)}</td>
                    <td className="py-1 text-ui/70 text-right font-mono">{s.weighted.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>)}
        </div>
      )}
    </div>
  );
};

const ResultRow = ({ label, value }: { label: string; value: string }) => (
  <div>
    <span className="k">{label}</span>
    <span className="v" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{value}</span>
  </div>
);
