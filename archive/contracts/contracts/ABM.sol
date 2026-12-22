// SPDX-License-Identifier: MIT
// ARCHIVED. DO NOT DEPLOY. Not audited, has known problems, does not belong to the current Abium network.
// В АРХИВЕ. НЕ ИСПОЛЬЗОВАТЬ. Аудита не было, есть известные проблемы, к текущей сети Abium отношения не имеет.
// See archive/contracts/README.md
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Capped} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Capped.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Pausable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title Abium (ABM)
/// @notice Расчётная единица сети и сообщества Abium. 21 000 000 ABM максимум, 8 знаков — как в нативной сети,
///         чтобы будущий мост был 1:1. Эмиссия — только ролью MINTER_ROLE и только в пределах cap.
/// @dev Роли: DEFAULT_ADMIN_ROLE (мультисиг команды), MINTER_ROLE, PAUSER_ROLE.
contract ABM is ERC20, ERC20Capped, ERC20Burnable, ERC20Pausable, ERC20Permit, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    uint256 public constant MAX_SUPPLY = 21_000_000 * 10 ** 8;

    constructor(address admin) ERC20("Abium", "ABM") ERC20Capped(MAX_SUPPLY) ERC20Permit("Abium") {
        require(admin != address(0), "ABM: zero admin");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    function decimals() public pure override returns (uint8) {
        return 8;
    }

    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    /// @notice Экстренная остановка переводов (компрометация ключей, атака на мост).
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Capped, ERC20Pausable) {
        super._update(from, to, value);
    }
}
