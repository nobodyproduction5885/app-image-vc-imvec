declare module 'commander' {
  export interface OptionValues {
    [key: string]: unknown;
  }

  export type ActionHandler = (options: OptionValues) => void | Promise<void>;

  export class Command {
    constructor(name?: string);
    name(value: string): this;
    description(value: string): this;
    command(nameAndArgs: string): Command;
    option(flags: string, description?: string, defaultValue?: string): this;
    requiredOption(flags: string, description?: string, defaultValue?: string): this;
    action(handler: ActionHandler): this;
    parse(argv?: readonly string[]): this;
    parseAsync(argv?: readonly string[]): Promise<this>;
  }
}
