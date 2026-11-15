export function speakerMatchThreshold(config={}){const v=Number(config.speakerMatchThreshold??.60);return Number.isFinite(v)&&v>=.5&&v<=.9?v:.60}
export const suggestsSpeaker=(score,runner,support,seconds=0)=>Number.isFinite(runner)&&((score>=.34&&score-runner>=.18&&support>=2)||(score>=.38&&score-runner>=.24)||(seconds>=1.5&&score>=.36&&score-runner>=.14));
export function speakerDisplayName(speaker){
 if(!speaker?.member_id&&speaker?.candidate_name)return '疑似'+speaker.candidate_name;
 return speaker?.name||'未知用户';
}
export const acceptsSpeaker=(score,runner,threshold)=>score>=threshold&&(runner==null||score-runner>=.05);
