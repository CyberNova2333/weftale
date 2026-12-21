// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置指令集 core（设计文稿 TBD 11，doc-v1.21.0；script:command-set@1 的内置条目）。
// 参数形状已由 IR schema 在装载时校验；这里只做执行。
import type { Condition, FlagOp, Instruction, IrText } from '../../shared/ir'
import { PRESENTATION_OPS } from '../../shared/ir'
import type { CommandHandler, CommandSet, SayLine } from './vm'
import { waitForDelay } from './abort'

const present = (op: string): CommandHandler => async (args, vm) => {
  await vm.present({ op, args } as Instruction)
}

export const CORE_COMMAND_SET: CommandSet = {
  ns: 'core',
  commands: {
    say: async (args, vm) => {
      await vm.say(args as unknown as SayLine)
    },
    choice: async (args, vm) => {
      const options = args.options as Array<{ text: IrText; edge: string }>
      const index = await vm.choose(args.prompt as IrText | undefined, options)
      return { edge: options[index]!.edge }
    },
    set: (args, vm) => {
      for (const op of args.ops as FlagOp[]) vm.flags.apply(op)
    },
    jump: (args) => ({ jump: args.to as string }),
    'jump-if': (args, vm) => (vm.evaluate(args.when as Condition) ? { jump: args.to as string } : undefined),
    wait: (args, vm) => (typeof vm.wait === 'function' ? vm.wait(args.ms as number) : waitForDelay(args.ms as number, vm.signal)),
    end: () => ({ end: true }),
    ...Object.fromEntries(PRESENTATION_OPS.map((op) => [op.slice('core:'.length), present(op)])),
  },
}
