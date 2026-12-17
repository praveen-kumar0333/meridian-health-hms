import { useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, RotateCcw, Square, Volume2 } from 'lucide-react';
import api from '../../services/api.js';
import { getErrorMessage } from '../../utils/formatters.js';

export default function VoiceControls({ text }) {
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [audioSrc, setAudioSrc] = useState('');
  const [playbackState, setPlaybackState] = useState('idle'); // idle | playing | paused
  const [errorMsg, setErrorMsg] = useState('');
  const audioRef = useRef(null);
  const instanceIdRef = useRef(`tts-${Math.random().toString(36).slice(2, 10)}`);

  useEffect(() => {
    const handleOtherPlay = (event) => {
      if (event.detail !== instanceIdRef.current && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setPlaybackState('paused');
      }
    };
    window.addEventListener('meridian-ai-tts-play', handleOtherPlay);
    return () => {
      window.removeEventListener('meridian-ai-tts-play', handleOtherPlay);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const announcePlay = () => {
    window.dispatchEvent(new CustomEvent('meridian-ai-tts-play', { detail: instanceIdRef.current }));
  };

  const createAudioElement = (src) => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    const audio = new Audio(src);
    audio.onended = () => setPlaybackState('idle');
    audio.onpause = () => {
      setPlaybackState((prev) => (prev === 'idle' ? 'idle' : 'paused'));
    };
    audio.onplay = () => {
      announcePlay();
      setPlaybackState('playing');
    };
    audio.onerror = () => {
      setPlaybackState('idle');
      setErrorMsg('Audio playback failed in this browser.');
    };
    audioRef.current = audio;
    return audio;
  };

  const handleListen = async () => {
    if (!text || loadingAudio) return;
    setErrorMsg('');

    if (audioSrc) {
      const audio = audioRef.current || createAudioElement(audioSrc);
      audio.currentTime = 0;
      try {
        announcePlay();
        await audio.play();
      } catch {
        setErrorMsg('Unable to start audio playback.');
      }
      return;
    }

    setLoadingAudio(true);
    try {
      const res = await api.post('/ai/tts', { text: String(text).slice(0, 2500) });
      const resolvedSrc = res.data?.audioDataUrl || res.data?.audioUrl || '';
      if (!resolvedSrc) {
        setErrorMsg('Voice audio could not be generated.');
        return;
      }
      setAudioSrc(resolvedSrc);
      const audio = createAudioElement(resolvedSrc);
      announcePlay();
      try {
        await audio.play();
      } catch (playErr) {
        if (playErr?.name === 'NotAllowedError') {
          setPlaybackState('paused');
          setErrorMsg('Audio ready — click Play to listen.');
        } else {
          setPlaybackState('idle');
          setErrorMsg('Audio playback failed in this browser.');
        }
      }
    } catch (err) {
      setErrorMsg(
        getErrorMessage(err, 'Voice playback is currently unavailable. You can continue reading text replies.')
      );
    } finally {
      setLoadingAudio(false);
    }
  };

  const handlePlayPause = async () => {
    setErrorMsg('');
    if (!audioRef.current) {
      await handleListen();
      return;
    }
    if (playbackState === 'playing') {
      audioRef.current.pause();
      setPlaybackState('paused');
    } else {
      try {
        await audioRef.current.play();
        setPlaybackState('playing');
      } catch {
        setErrorMsg('Unable to resume audio playback.');
      }
    }
  };

  const handleReplay = async () => {
    setErrorMsg('');
    if (!audioSrc) {
      await handleListen();
      return;
    }
    const audio = audioRef.current || createAudioElement(audioSrc);
    audio.currentTime = 0;
    try {
      await audio.play();
      setPlaybackState('playing');
    } catch {
      setErrorMsg('Unable to replay audio.');
    }
  };

  const handleStop = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlaybackState('idle');
  };

  return (
    <div className="ai-voice-bar">
      {!audioSrc ? (
        <button
          type="button"
          className="ai-voice-btn"
          onClick={handleListen}
          disabled={loadingAudio}
          aria-label="Listen to AI response"
        >
          {loadingAudio ? <Loader2 size={13} className="spin-icon" /> : <Volume2 size={13} />}
          {loadingAudio ? 'Generating voice...' : 'Listen'}
        </button>
      ) : (
        <>
          <button
            type="button"
            className={`ai-voice-btn ${playbackState === 'playing' ? 'is-active' : ''}`}
            onClick={handlePlayPause}
            aria-label={playbackState === 'playing' ? 'Pause audio' : 'Play audio'}
          >
            {playbackState === 'playing' ? <Pause size={13} /> : <Play size={13} />}
            {playbackState === 'playing' ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="ai-voice-btn"
            onClick={handleReplay}
            aria-label="Replay audio"
          >
            <RotateCcw size={13} />
            Replay
          </button>
          {playbackState !== 'idle' && (
            <button
              type="button"
              className="ai-voice-btn"
              onClick={handleStop}
              aria-label="Stop audio"
            >
              <Square size={12} />
              Stop
            </button>
          )}
        </>
      )}

      {errorMsg && <span className="ai-voice-error">{errorMsg}</span>}
    </div>
  );
}
