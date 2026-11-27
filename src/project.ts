export const PROJECT_LIMITS = {
  memoryChars: 6_000,
  skillNameChars: 80,
  skillDescriptionChars: 300,
  skillContentChars: 12_000,
  maxSkills: 30,
} as const;

export interface ProjectMemory {
  content: string;
  revision: string;
  updatedAt: string | null;
}

export interface ProjectSkillSummary {
  id: string;
  name: string;
  description: string;
  revision: string;
  updatedAt: string;
}

export interface ProjectSkill extends ProjectSkillSummary {
  content: string;
}

export interface ProjectState {
  memory: ProjectMemory;
  skills: ProjectSkillSummary[];
}
