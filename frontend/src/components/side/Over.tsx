import { useState, type ReactNode } from "react";
import { TITLE } from "../jukebox/parts";
import { recallChoices, usePage } from "./usePage";
import "./side.css";

/** The whole page while there is no session to show: opening, ended, not found. */
export function Over({ children, ...rest }: { children: ReactNode; role?: "status" }) {
  usePage(useState(recallChoices)[0]);
  return (
    <div className="sd">
      <div className="over" {...rest}>
        <img className="logo" src="/favicon.svg" alt="" />
        <h1>{TITLE}</h1>
        {children}
      </div>
    </div>
  );
}
