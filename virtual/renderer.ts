import { mount } from "svelte";
import "rom-ui/styles";
import "./styles.css";
import Lab from "./Lab.svelte";

mount(Lab, { target: document.getElementById("lab")! });
