export interface ChatCitation {
  index: number;
  docId: string;
  title: string;
  fileName: string;
  heading: string;
  quote: string;
  revision: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}
