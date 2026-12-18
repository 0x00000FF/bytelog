import { config } from "@fortawesome/fontawesome-svg-core";

// The stylesheet is imported once in the root layout; don't inject it again at runtime.
config.autoAddCss = false;

export { FontAwesomeIcon as Icon } from "@fortawesome/react-fontawesome";
export {
  faArrowUpRightFromSquare,
  faChevronLeft,
  faChevronRight,
  faClockRotateLeft,
  faCircleExclamation,
  faEyeSlash,
  faFeather,
  faFileArrowDown,
  faFloppyDisk,
  faFolder,
  faFolderOpen,
  faGlobe,
  faLink,
  faLock,
  faMagnifyingGlass,
  faPaperclip,
  faPen,
  faPenToSquare,
  faPlus,
  faQuoteLeft,
  faReply,
  faRightFromBracket,
  faRightToBracket,
  faRotateLeft,
  faSpinner,
  faTag,
  faTrash,
  faUnlock,
  faUser,
  faUserPlus,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";
