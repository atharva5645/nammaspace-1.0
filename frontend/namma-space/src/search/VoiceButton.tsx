import './place-search.css';

type VoiceButtonProps = { listening: boolean; onClick: () => void };

export function VoiceButton({ listening, onClick }: VoiceButtonProps) {
    return (
        <button type="button" className={`ns-voice-btn ${listening ? 'is-listening' : ''}`} onClick={onClick}
            aria-label={listening ? 'Stop listening' : 'Search by voice'}
            title={listening ? 'Stop listening' : 'Search by voice. Your browser may send the audio to its speech service.'}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
        </button>
    );
}
