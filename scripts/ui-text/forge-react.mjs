// UI Kit stand-ins: every component is a host element named after itself. Element-valued props
// (EmptyState actions, SectionMessage actions…) are rendered as children so they show in the dump.
import React from '../../node_modules/react/index.js';
export const state = { root: null, ctx: {} };
const isEl = (v) => React.isValidElement(v) || (Array.isArray(v) && v.some((x) => React.isValidElement(x)));
const mk = (name) => {
  const C = (props) => {
    const kids = [];
    const rest = {};
    for (const [k, v] of Object.entries(props)) {
      if (k === 'children') continue;
      if (isEl(v)) kids.push(React.createElement('prop:' + k, { key: k }, v));
      else rest[k] = v;
    }
    return React.createElement(name, rest, ...kids, props.children);
  };
  C.displayName = name;
  return C;
};
const NAMES = 'Box Button ButtonGroup CodeBlock DynamicTable EmptyState Heading Inline Label Link List ListItem Lozenge Modal ModalBody ModalFooter ModalHeader ModalTitle ModalTransition ProgressTracker RadioGroup SectionMessage Spinner Stack Strong Em Tab TabList TabPanel Tabs Text TextArea Textfield Toggle User Code Image Badge Checkbox Select Form Tooltip Icon Frame AdfRenderer Popup'.split(' ');
const C = Object.fromEntries(NAMES.map((n) => [n, mk(n)]));
export const { Box, Button, ButtonGroup, CodeBlock, DynamicTable, EmptyState, Heading, Inline, Label, Link, List, ListItem, Lozenge, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle, ModalTransition, ProgressTracker, RadioGroup, SectionMessage, Spinner, Stack, Strong, Em, Tab, TabList, TabPanel, Tabs, Text, TextArea, Textfield, Toggle, User, Code, Image, Badge, Checkbox, Select, Form, Tooltip, Icon, Frame, AdfRenderer, Popup } = C;
export const xcss = (x) => x;
export const useProductContext = () => state.ctx;
export const useConfig = () => ({});
export default { render(el) { state.root = el; } };
