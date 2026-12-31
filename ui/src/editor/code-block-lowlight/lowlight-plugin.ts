import {
  findChildren,
  PMNode,
  Plugin,
  PluginKey,
  Decoration,
  DecorationSet,
} from "@halo-dev/richtext-editor";

import highlight from "highlight.js/lib/core";

function parseNodes(
  nodes: any[],
  className: string[] = [],
): { text: string; classes: string[] }[] {
  return nodes
    .map((node) => {
      const classes = [
        ...className,
        ...(node.properties ? node.properties.className : []),
      ];

      if (node.children) {
        return parseNodes(node.children, classes);
      }

      return {
        text: node.value,
        classes,
      };
    })
    .flat();
}

function getHighlightNodes(result: any) {
  // `.value` for lowlight v1, `.children` for lowlight v2
  return result.value || result.children || [];
}

function registered(aliasOrLanguage: string) {
  return Boolean(highlight.getLanguage(aliasOrLanguage));
}

function getDecorations({
  doc,
  name,
  lowlight,
  defaultLanguage,
}: {
  doc: PMNode;
  name: string;
  lowlight: any;
  defaultLanguage: string | null | undefined;
}) {
  const decorations: Decoration[] = [];

  findChildren(doc, (node) => node.type.name === name).forEach((block) => {
    let from = block.pos + 1;
    const language = block.node.attrs.language || defaultLanguage;
    const languages = lowlight.listLanguages();

    const nodes =
      language && (languages.includes(language) || registered(language))
        ? getHighlightNodes(
            lowlight.highlight(language, block.node.textContent),
          )
        : getHighlightNodes(lowlight.highlightAuto(block.node.textContent));

    parseNodes(nodes).forEach((node) => {
      const to = from + node.text.length;

      if (node.classes.length) {
        const decoration = Decoration.inline(from, to, {
          class: node.classes.join(" "),
        });

        decorations.push(decoration);
      }

      from = to;
    });
  });

  return DecorationSet.create(doc, decorations);
}

function isFunction(param: any) {
  return typeof param === "function";
}

interface LowlightPluginState {
  decorations: DecorationSet;
  needsRefresh: boolean;
}

const REFRESH_META = "lowlightRefresh";

export function LowlightPlugin({
  name,
  lowlight,
  defaultLanguage,
}: {
  name: string;
  lowlight: any;
  defaultLanguage: string | null | undefined;
}) {
  if (
    !["highlight", "highlightAuto", "listLanguages"].every((api) =>
      isFunction(lowlight[api]),
    )
  ) {
    throw Error(
      "You should provide an instance of lowlight to use the code-block-lowlight extension",
    );
  }

  const lowlightPlugin: Plugin<LowlightPluginState> = new Plugin({
    key: new PluginKey("custom-lowlight"),

    state: {
      init: (_, { doc }): LowlightPluginState => ({
        decorations: getDecorations({
          doc,
          name,
          lowlight,
          defaultLanguage,
        }),
        needsRefresh: false,
      }),
      apply: (transaction, state, oldState, newState) => {
        const oldNodeName = oldState.selection.$head.parent.type.name;
        const newNodeName = newState.selection.$head.parent.type.name;
        const oldNodes = findChildren(
          oldState.doc,
          (node) => node.type.name === name,
        );
        const newNodes = findChildren(
          newState.doc,
          (node) => node.type.name === name,
        );

        const shouldUpdate =
          transaction.docChanged &&
          // Apply decorations if:
          // selection includes named node,
          ([oldNodeName, newNodeName].includes(name) ||
            // OR transaction adds/removes named node,
            newNodes.length !== oldNodes.length ||
            // OR transaction has changes that completely encapsulte a node
            // (for example, a transaction that affects the entire document).
            // Such transactions can happen during collab syncing via y-prosemirror, for example.
            transaction.steps.some((step) => {
              return (
                // @ts-ignore
                step.from !== undefined &&
                // @ts-ignore
                step.to !== undefined &&
                oldNodes.some((node) => {
                  // @ts-ignore
                  return (
                    // @ts-ignore
                    node.pos >= step.from &&
                    // @ts-ignore
                    node.pos + node.node.nodeSize <= step.to
                  );
                })
              );
            }));

        if (shouldUpdate && transaction.getMeta("composition")) {
          return {
            decorations: state.decorations.map(
              transaction.mapping,
              transaction.doc,
            ),
            needsRefresh: true,
          };
        }

        if (transaction.getMeta(REFRESH_META)) {
          return state.needsRefresh
            ? {
                decorations: getDecorations({
                  doc: transaction.doc,
                  name,
                  lowlight,
                  defaultLanguage,
                }),
                needsRefresh: false,
              }
            : state;
        }

        if (shouldUpdate) {
          return {
            decorations: getDecorations({
              doc: transaction.doc,
              name,
              lowlight,
              defaultLanguage,
            }),
            needsRefresh: false,
          };
        }

        return {
          decorations: state.decorations.map(
            transaction.mapping,
            transaction.doc,
          ),
          needsRefresh: state.needsRefresh,
        };
      },
    },

    props: {
      decorations(state) {
        return lowlightPlugin.getState(state)?.decorations;
      },
    },

    view(view) {
      let destroyed = false;

      const onCompositionEnd = () => {
        setTimeout(() => {
          if (destroyed || view.composing) {
            return;
          }
          if (!lowlightPlugin.getState(view.state)?.needsRefresh) {
            return;
          }
          view.dispatch(view.state.tr.setMeta(REFRESH_META, true));
        }, 0);
      };

      view.dom.addEventListener("compositionend", onCompositionEnd);

      return {
        destroy() {
          destroyed = true;
          view.dom.removeEventListener("compositionend", onCompositionEnd);
        },
      };
    },
  });

  return lowlightPlugin;
}
