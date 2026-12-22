import type {
  CleanupReport,
  Detection,
  DeviceModel,
  Eol,
  LoadIssueCode,
  ModelHints,
  OsId,
  Outline,
  SyntaxDiagnostic,
  ShowFile,
  SyntaxFamily,
  TextEncodingName,
} from '@ncv/core';

/** A file to read; those of the archive keep their path and their id there. */
export interface LoadInput {
  name: string;
  buffer: ArrayBuffer;
  /** Where the file was when first loaded, for the files of the archive. */
  path?: string[];
  /** Id of the file in the archive of the client. */
  archiveId?: string;
  /** Date of the file on the user's computer, in milliseconds. */
  lastModified?: number;
  /**
   * A configuration made by the app (#69): a proposed version of the device with this hostname,
   * whatever hostname it has itself.
   */
  proposedFor?: string;
}

/** Messages from the page to the worker. */
export type WorkerRequest =
  | { type: 'load'; batch: number; files: LoadInput[] }
  | { type: 'structure'; id: string; family: SyntaxFamily; os?: OsId; hints: ModelHints }
  | { type: 'forget'; ids: string[] }
  /**
   * The parts of the Check Point policies go with their gateways (#49): the devices that can
   * get them, and the host names given by hand to the files of the policy (file → host name).
   */
  | {
      type: 'policy';
      devices: { id: string; hostname: string }[];
      manual: [file: string, hostname: string][];
    };

/** Which files of a policy every gateway has, and the files that are not valid JSON. */
export interface PolicyLinks {
  links: [device: string, files: string[]][];
  errors: [file: string, message: string][];
}

export interface StructureData {
  family: SyntaxFamily;
  /** Pairs of 1-based [first line, last line]. */
  folds: Int32Array;
  outline: Outline;
  diagnostics: SyntaxDiagnostic[];
  /** Neutral model, when the operating system has a driver. */
  model: DeviceModel | null;
  /**
   * A system recognised without a reader (#64): the name and the place of the device, for the
   * map and the sites only.
   */
  placeholder: DeviceModel | null;
  /** Commands and real state, when the file holds the output of show commands. */
  show: ShowFile | null;
  /** The cleanup report of the rules and objects of the device (#20, part 2). */
  cleanup: CleanupReport | null;
}

export interface TextFileMessage {
  type: 'text';
  batch: number;
  id: string;
  path: string[];
  name: string;
  size: number;
  text: string;
  /** The original bytes, for "download the original". */
  bytes: ArrayBuffer;
  encoding: TextEncodingName;
  bom: boolean;
  eol: Eol;
  /** The text is made from the file, which is not text (#61): the bytes are the original. */
  rendered?: 'unifi-backup';
  lineCount: number;
  detection: Detection;
  structure: StructureData;
  /** When the configuration was last changed, if written in it. */
  configDate?: string;
  archiveId?: string;
  lastModified?: number;
  proposedFor?: string;
}

export interface IssueMessage {
  type: 'issue';
  batch: number;
  id: string;
  path: string[];
  size?: number;
  code: LoadIssueCode;
  archiveId?: string;
}

/** Messages from the worker to the page. */
export type WorkerMessage =
  | TextFileMessage
  | IssueMessage
  | { type: 'done'; batch: number }
  | { type: 'structure'; id: string; structure: StructureData }
  | ({ type: 'policy' } & PolicyLinks)
  | { type: 'error'; batch?: number; message: string };
