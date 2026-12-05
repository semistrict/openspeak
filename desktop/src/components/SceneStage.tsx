import { useState } from 'react';
import type { LearningScene, SceneItem } from '@openspeak/core';
import { ChevronIcon } from './Icons';

interface SceneStageProps {
  scene: LearningScene;
  onSelectItem: (item: SceneItem) => void;
  defaultCollapsed?: boolean;
}

export function SceneStage({ scene, onSelectItem, defaultCollapsed = false }: SceneStageProps) {
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);

  return (
    <div className={`scene-card ${isCollapsed ? 'collapsed' : ''}`}>
      <div
        className="scene-header clickable"
        onClick={() => setIsCollapsed(prev => !prev)}
      >
        <div className="scene-title-wrap">
          <span className="scene-title">
            {scene.title} · {scene.language}
          </span>
          {isCollapsed ? (
            <span className="scene-count-pill">{scene.items.length} words</span>
          ) : null}
        </div>
        <button
          type="button"
          className="collapse-btn"
          onClick={e => {
            e.stopPropagation();
            setIsCollapsed(prev => !prev);
          }}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? 'Expand scene' : 'Collapse scene'}
        >
          <span>{isCollapsed ? 'Expand' : 'Collapse'}</span>
          <ChevronIcon size={13} direction={isCollapsed ? 'down' : 'up'} />
        </button>
      </div>
      {!isCollapsed ? (
        <div
          className="scene-stage"
          style={{
            background: `linear-gradient(180deg, ${scene.palette.skyTop}, ${scene.palette.skyBottom})`,
          }}
        >
          <div className="scene-ground" style={{ background: scene.palette.groundColor }} />
          {scene.ambientProps.map(prop => (
            <div
              key={prop.id}
              className={`scene-prop anim-${prop.animation}`}
              style={{
                left: `${prop.x * 100}%`,
                top: `${prop.y * 100}%`,
                fontSize: `${Math.round(20 * prop.scale)}px`,
              }}
            >
              {prop.emoji}
            </div>
          ))}
          {scene.items.map(item => (
            <button
              key={item.id}
              className={`scene-item-btn anim-${item.animation} ${item.state}`}
              style={{
                left: `${item.x * 100}%`,
                top: `${item.y * 100}%`,
              }}
              onClick={() => onSelectItem(item)}
              title={`${item.targetWord} — ${item.translation} (${item.phonetic})`}
            >
              <span className="scene-item-emoji">{item.emoji}</span>
              <span className="scene-item-word">{item.targetWord}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
